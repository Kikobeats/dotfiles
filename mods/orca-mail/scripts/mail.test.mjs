import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { format, needsAction } from './sort.mjs'
import { tempDir } from '../../../skills/temp-dir.mjs'

const HOOK = join(import.meta.dirname, 'mail.sh')
const HANDLE = 'term_me'
const WAKE_CLAUDE = 2
const DEFAULT_HOOK_TIMEOUT_SECONDS = 600
const POLL_MS = 20
const DEADLINE_MS = 8_000

const FAKE_CLAUDE = `#!/bin/bash
bash "${HOOK}" "$1"
exit $?
`
const FAKE_ORCA = `#!/bin/bash
echo "$*" >> "$FAKE_DIR/calls"
[ -e "$FAKE_DIR/broken" ] && exit 1
[ -e "$FAKE_DIR/empty" ] && { echo '{"ok":true,"result":{"messages":[]}}'; exit 0; }
for _ in $(seq 10); do
  if mv "$FAKE_DIR/inbox" "$FAKE_DIR/read-$$" 2>/dev/null; then sleep "\${PRINT_DELAY:-0}"; cat "$FAKE_DIR/read-$$"; exit 0; fi
  sleep 0.05
done
echo '{"ok":true,"result":{"messages":[]}}'
`

const message = (id, fields = {}) => ({
  id: `msg_${id}`,
  type: 'status',
  priority: 'normal',
  thread_id: null,
  from_handle: 'term_other',
  to_handle: HANDLE,
  subject: `subject ${id}`,
  body: `body ${id}`,
  payload: null,
  created_at: '2026-12-31T19:42:37Z',
  ...fields
})

const executable = (path, source) => {
  writeFileSync(path, source)
  chmodSync(path, 0o755)
}

const session = t => {
  const dir = tempDir('orca-mail-')
  const mailbox = join(dir, 'mail', HANDLE)
  executable(join(dir, 'claude'), FAKE_CLAUDE)
  executable(join(dir, 'orca'), FAKE_ORCA)
  const started = []
  t.after(() => {
    for (const child of started) {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {}
    }
  })

  const start = (action, { input = { hook_event_name: 'Stop' }, env = {}, agent = 'claude' } = {}) => {
    const child = spawn(join(dir, agent), [action], {
      detached: true,
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        FAKE_DIR: dir,
        ORCA_MAIL_DIR: join(dir, 'mail'),
        ORCA_MAIL_RETRY_SECONDS: '0',
        ORCA_TERMINAL_HANDLE: HANDLE,
        CLAUDE_CODE_ENTRYPOINT: 'cli',
        ...env
      }
    })
    started.push(child)
    const output = { stdout: '', stderr: '' }
    child.stdout.on('data', chunk => (output.stdout += chunk))
    child.stderr.on('data', chunk => (output.stderr += chunk))
    child.done = new Promise(resolve => child.on('close', code => resolve({ code, ...output })))
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify(input))
    return child
  }

  return {
    dir,
    start,
    run: (action, options) => start(action, options).done,
    receive: (...messages) => {
      writeFileSync(join(dir, 'draft'), JSON.stringify({ ok: true, result: { messages } }))
      renameSync(join(dir, 'draft'), join(dir, 'inbox'))
    },
    isListening: () => existsSync(join(mailbox, 'listener')),
    stored: () => (existsSync(mailbox) ? readdirSync(mailbox).filter(name => name.startsWith('mail-')) : []),
    listenerPid: () => Number(readFileSync(join(mailbox, 'listener'), 'utf8').split(' ')[0]),
    calls: () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : []),
    mailbox
  }
}

const until = async condition => {
  const deadline = Date.now() + DEADLINE_MS
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('the condition never held')
    await sleep(POLL_MS)
  }
}

const isGone = pid => {
  try {
    return !process.kill(pid, 0)
  } catch {
    return true
  }
}

const typed = prompt => ({ hook_event_name: 'UserPromptSubmit', prompt })

test('the listener runs where it can wake Claude, for longer than the default timeout', () => {
  const { hooks } = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'hooks', 'hooks.json'), 'utf8'))
  for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
    const listener = hooks[event].flatMap(entry => entry.hooks).find(hook => hook.command.endsWith(' listen'))
    assert.equal(listener.asyncRewake, true)
    assert.ok(listener.timeout > DEFAULT_HOOK_TIMEOUT_SECONDS)
  }
})

test('only a plain status or heartbeat can wait', () => {
  assert.equal(needsAction(message(1)), false)
  assert.equal(needsAction(message(1, { type: 'heartbeat' })), false)
  for (const type of ['question', 'handoff', 'escalation', 'worker_done', 'merge_ready', 'decision_gate', 'dispatch', 'a_new_type']) {
    assert.equal(needsAction(message(1, { type })), true, type)
  }
  assert.equal(needsAction(message(1, { thread_id: 'msg_0' })), true)
  assert.equal(needsAction(message(1, { priority: 'high' })), true)
  assert.equal(needsAction(message(1, { priority: 'urgent' })), true)
})

test('the reply command names the terminal, but not a run or dispatch mailbox', () => {
  assert.match(format(message(1)), /reply --id msg_1 --from term_me --body/)
  assert.match(format(message(1, { to_handle: 'run:7' })), /reply --id msg_1 --body/)
  assert.match(format(message(1, { to_handle: 'dispatch:7' })), /reply --id msg_1 --body/)
})

test('the text of a message carries its payload, and its priority when it is pressing', () => {
  assert.doesNotMatch(format(message(1)), /Payload|normal/)
  assert.match(format(message(1, { payload: '{"taskId":"t1"}' })), /\nPayload: \{"taskId":"t1"\}\n/)
  assert.match(format(message(1, { priority: 'urgent' })), /\(status, urgent\): subject 1/)
})

test('a question wakes Claude with its text', async t => {
  const { receive, run, stored, isListening } = session(t)
  receive(message(1, { type: 'question' }))
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /subject 1\nbody 1/)
  assert.deepEqual(stored(), [])
  assert.equal(isListening(), false)
})

test('a status does not wake Claude and is handed over once with the next prompt', async t => {
  const { receive, start, run, stored } = session(t)
  receive(message(1))
  const listener = start('listen')
  await until(() => stored().length === 1)
  assert.equal(listener.exitCode, null)
  const { code, stdout } = await run('deliver')
  assert.equal(code, 0)
  assert.match(stdout, /subject 1/)
  const again = await run('deliver')
  assert.equal(again.stdout, '')
  assert.equal(again.code, 0)
})

test('waiting status updates come along, oldest first, when something wakes Claude', async t => {
  const { receive, start, stored } = session(t)
  receive(message(1))
  const listener = start('listen')
  await until(() => stored().length === 1)
  receive(message(2, { type: 'handoff', created_at: '2026-12-31T19:50:00Z' }))
  const { code, stderr } = await listener.done
  assert.equal(code, WAKE_CLAUDE)
  assert.ok(stderr.indexOf('subject 1') < stderr.indexOf('subject 2'))
  assert.ok(stderr.includes('subject 1'))
})

test('a second hook of the same Claude leaves the first listener in place', async t => {
  const { dir, start, isListening, listenerPid } = session(t)
  executable(join(dir, 'claude'), `#!/bin/bash
input=$(cat)
bash "${HOOK}" listen <<< "$input" &
sleep 0.5
bash "${HOOK}" listen <<< "$input"
echo "second: $?"
wait
`)
  const claude = start('listen')
  let printed = ''
  claude.stdout.on('data', chunk => (printed += chunk))
  await until(isListening)
  const pid = listenerPid()
  await until(() => printed.includes('second: 0'))
  assert.equal(listenerPid(), pid)
})

test('a new Claude in the same terminal takes over from the old listener', async t => {
  const { start, isListening, listenerPid } = session(t)
  const old = start('listen')
  await until(isListening)
  const oldPid = listenerPid()
  start('listen')
  await old.done
  await until(() => isListening() && listenerPid() !== oldPid)
})

test('mail picked up by a listener that died is delivered by the next one', async t => {
  const { mailbox, run } = session(t)
  mkdirSync(mailbox, { recursive: true })
  writeFileSync(join(mailbox, 'batch'), JSON.stringify({ result: { messages: [message(1, { type: 'question' })] } }))
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /subject 1/)
})

test('mail that cannot be parsed is delivered as it came instead of dropped', async t => {
  const { mailbox, run } = session(t)
  mkdirSync(mailbox, { recursive: true })
  writeFileSync(join(mailbox, 'batch'), '{"result":{"messages":[{"subject":"cut off')
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /cut off/)
})

test('after five wake-ups without a typed prompt it lets Orca type, and a typed prompt starts it again', async t => {
  const { receive, run, calls } = session(t)
  const wake = async input => {
    receive(message(1, { type: 'question' }))
    return (await run('listen', { input })).code
  }
  for (let turn = 0; turn < 5; turn++) assert.equal(await wake(), WAKE_CLAUDE)
  const before = calls().length
  assert.equal(await wake(), 0)
  assert.equal(await wake(typed('<task-notification>\n<summary>Stop hook feedback</summary>')), 0)
  assert.equal(calls().length, before)
  assert.equal(await wake(typed('You have 1 orchestration message.')), WAKE_CLAUDE)
})

test('it stays out of headless runs, other agents and terminals outside Orca', async t => {
  const { receive, run, calls } = session(t)
  receive(message(1, { type: 'question' }))
  for (const env of [{ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, { CLAUDE_CODE_ENTRYPOINT: '' }, { ORCA_TERMINAL_HANDLE: '' }]) {
    assert.equal((await run('listen', { env })).code, 0)
  }
  assert.deepEqual(calls(), [])
})

test('it gives up when orca keeps failing, so Orca can announce mail itself', async t => {
  const { dir, run, calls, isListening } = session(t)
  writeFileSync(join(dir, 'broken'), '')
  const { code, stderr } = await run('listen')
  assert.equal(code, 0)
  assert.equal(stderr, '')
  assert.equal(calls().length, 3)
  assert.equal(isListening(), false)
})

test('it stops when Claude is gone and keeps the mail for the next session', async t => {
  const { start, receive, isListening, listenerPid, run } = session(t)
  const claude = start('listen')
  await until(isListening)
  const pid = listenerPid()
  claude.kill('SIGKILL')
  receive(message(1, { type: 'question' }))
  await until(() => isGone(pid))
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /subject 1/)
})

for (const signal of ['SIGTERM', 'SIGKILL']) {
  test(`mail a check has already taken survives ${signal} on its listener`, async t => {
    const { start, receive, isListening, listenerPid, run, dir } = session(t)
    start('listen', { env: { PRINT_DELAY: '0.6' } })
    await until(isListening)
    receive(message(1, { type: 'question' }))
    await until(() => !existsSync(join(dir, 'inbox')))
    process.kill(listenerPid(), signal)
    const { code, stderr } = await run('listen')
    assert.equal(code, WAKE_CLAUDE)
    assert.match(stderr, /subject 1/)
  })
}

test('two hooks that take over at once end with one listener and lose no mail', async t => {
  const { dir, start, receive, isListening, listenerPid } = session(t)
  start('listen')
  await until(isListening)
  const old = listenerPid()
  executable(join(dir, 'claude'), `#!/bin/bash
input=$(cat)
bash "${HOOK}" listen <<< "$input" &
sleep 0.075
bash "${HOOK}" listen <<< "$input" &
wait
`)
  const claude = start('listen')
  await until(() => isGone(old) && isListening() && listenerPid() !== old)
  let woken = ''
  claude.stderr.on('data', chunk => (woken += chunk))
  for (const id of [1, 2]) {
    receive(message(id, { type: 'question' }))
    await until(() => woken.includes(`subject ${id}`))
  }
  assert.deepEqual(woken.match(/subject \d/g), ['subject 1', 'subject 2'])
})

test('mail a killed hook had begun to print is delivered again', async t => {
  const { mailbox, run } = session(t)
  mkdirSync(mailbox, { recursive: true })
  writeFileSync(join(mailbox, 'taken-999999-mail-1-wake'), 'half printed')
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /half printed/)
})

test('a status Orca announced by typing reaches the turn that line started', async t => {
  const { receive, run } = session(t)
  receive(message(1))
  const { code, stderr } = await run('listen', { input: typed('\nYou have 1 orchestration message. Run `orca orchestration check`.') })
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /subject 1/)
})

test('a message with no date does not repeat the rest of its batch', async t => {
  const { receive, run } = session(t)
  receive(message(1, { type: 'question' }), message(2, { type: 'question', created_at: null }))
  const { stderr } = await run('listen')
  assert.equal(stderr.split('subject 1').length, 2)
  assert.equal(stderr.split('subject 2').length, 2)
})

test('a long message is cut and names the file with all of it', async t => {
  const { receive, run } = session(t)
  const body = `${'x'.repeat(50_000)}END`
  receive(message(1, { type: 'question', body }))
  const { stderr } = await run('listen')
  assert.ok(stderr.length < 5_000)
  assert.equal(readFileSync(stderr.match(/full message in (.+)\]/)[1], 'utf8'), body)
})

test('mail over the size of one wake-up is split, and the rest wakes Claude next', async t => {
  const { receive, run } = session(t)
  const body = 'x'.repeat(7_900)
  receive(...Array.from({ length: 15 }, (_, index) => message(index + 100, { type: 'question', body })))
  const first = await run('listen')
  const second = await run('listen')
  assert.ok(first.stderr.length < 90_000)
  assert.equal(second.code, WAKE_CLAUDE)
  assert.equal(`${first.stderr}${second.stderr}`.match(/subject \d+/g).length, 15)
})

test('checks that return empty at once do not spin', async t => {
  const { dir, start, calls } = session(t)
  writeFileSync(join(dir, 'empty'), '')
  start('listen')
  await sleep(2_500)
  assert.ok(calls().length <= 4, `${calls().length} calls`)
})

test('a wake-up whose mail another hook takes first is not sent empty, nor counted', async t => {
  const { dir, mailbox, start, receive, stored, calls } = session(t)
  executable(
    join(dir, 'mv'),
    `#!/bin/bash
case "$2" in */taken-*) [ -e "$FAKE_DIR/taken-elsewhere" ] && { rm "$1"; exit 1; } ;; esac
exec /bin/mv "$@"
`
  )
  writeFileSync(join(dir, 'taken-elsewhere'), '')
  receive(message(1, { type: 'question' }))
  const listener = start('listen')
  await until(() => calls().length > 1)
  assert.deepEqual(stored(), [])
  assert.equal(listener.exitCode, null)
  rmSync(join(dir, 'taken-elsewhere'))
  assert.equal(existsSync(join(mailbox, 'wakes')), false)
  receive(message(2, { type: 'question' }))
  const { code, stderr } = await listener.done
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /subject 2/)
})

test('mail is delivered when the stat on PATH is not the macOS one', async t => {
  const { dir, receive, run } = session(t)
  executable(join(dir, 'stat'), '#!/bin/bash\nexit 1\n')
  receive(message(1, { type: 'question' }))
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /subject 1/)
})

const LONG_AGO = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

const oldLongMail = mailbox => {
  mkdirSync(mailbox, { recursive: true })
  const path = join(mailbox, 'long-msg_1.txt')
  writeFileSync(path, 'the whole body')
  utimesSync(path, LONG_AGO, LONG_AGO)
  return path
}

for (const stored of ['mail-1-wait', `taken-${process.pid}-mail-1-wait`]) {
  test(`an old long message is kept while ${stored.split('-')[0]} mail may still name it`, async t => {
    const { mailbox, start, calls } = session(t)
    const long = oldLongMail(mailbox)
    writeFileSync(join(mailbox, stored), 'stored')
    start('listen')
    await until(() => calls().length > 0)
    assert.equal(existsSync(long), true)
  })
}

test('an old long message no mail names is removed', async t => {
  const { mailbox, start, calls } = session(t)
  const long = oldLongMail(mailbox)
  start('listen')
  await until(() => calls().length > 0)
  assert.equal(existsSync(long), false)
})

test('delivering mail keeps its long message for another week', async t => {
  const { mailbox, run } = session(t)
  const long = oldLongMail(mailbox)
  writeFileSync(join(mailbox, 'mail-1-wait'), 'stored')
  await run('deliver')
  assert.ok(statSync(long).mtimeMs > LONG_AGO.getTime())
})

test('it stays out of a session whose parent is another agent', async t => {
  const { dir, start, receive, calls } = session(t)
  executable(join(dir, 'grok'), FAKE_CLAUDE)
  receive(message(1, { type: 'question' }))
  const child = start('listen', { agent: 'grok' })
  assert.equal((await child.done).code, 0)
  assert.deepEqual(calls(), [])
})

test('the introduction is printed once for all the mail of a wake-up', async t => {
  const { receive, run } = session(t)
  receive(message(1, { type: 'question' }), message(2, { type: 'question' }))
  const { stderr } = await run('listen')
  assert.equal(stderr.match(/Orca mail for this session/g).length, 1)
})

test('an answer from orca that holds an error is not handed over as mail', async t => {
  const { mailbox, start, calls, stored } = session(t)
  mkdirSync(mailbox, { recursive: true })
  writeFileSync(join(mailbox, 'batch'), JSON.stringify({ ok: false, error: { code: 'runtime_error' } }))
  const listener = start('listen')
  await until(() => calls().length > 0)
  assert.deepEqual(stored(), [])
  assert.equal(listener.exitCode, null)
})

for (const [whom, signal] of [
  ['the listener', pid => process.kill(pid, 'SIGTERM')],
  ['its whole group', (pid, group) => process.kill(-group, 'SIGTERM')]
]) {
  test(`a signal to ${whom} during sorting ends it once the mail is sorted`, async t => {
    const { dir, start, run, receive, listenerPid, stored } = session(t)
    executable(
      join(dir, 'node'),
      `#!/bin/bash
touch "$FAKE_DIR/sorting"
sleep 0.5
exec "${process.execPath}" "$@"
`
    )
    receive(message(1))
    const listener = start('listen', { input: typed('You have 1 orchestration message.') })
    await until(() => existsSync(join(dir, 'sorting')))
    const pid = listenerPid()
    signal(pid, listener.pid)
    await until(() => isGone(pid))
    assert.equal(stored().length, 1)
    assert.match(stored()[0], /msg_1-wake$/)
    const { code, stderr } = await run('listen')
    assert.equal(code, WAKE_CLAUDE)
    assert.equal(stderr.match(/subject 1/g).length, 1)
  })
}

test('a message larger than a whole wake-up is still delivered', async t => {
  const { receive, run } = session(t)
  receive(message(1, { type: 'question', payload: 'p'.repeat(90_000) }))
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /subject 1/)
})

test('mail another hook is still printing is left to it', async t => {
  const { mailbox, start, calls } = session(t)
  mkdirSync(mailbox, { recursive: true })
  const taken = join(mailbox, `taken-${process.pid}-mail-1-wake`)
  writeFileSync(taken, 'being printed')
  const listener = start('listen')
  await until(() => calls().length > 0)
  assert.equal(existsSync(taken), true)
  assert.equal(listener.exitCode, null)
})

test('the line Orca types for new mail counts as an announcement', async t => {
  const { receive, run } = session(t)
  receive(message(1))
  const { code } = await run('listen', { input: typed('You have 2 new orchestration messages.') })
  assert.equal(code, WAKE_CLAUDE)
})

test('a process that reuses the pid of an old listener is not killed', async t => {
  const { mailbox, run, start, calls } = session(t)
  mkdirSync(mailbox, { recursive: true })
  const bystander = spawn('sleep', ['30'])
  const holder = spawn('lockf', ['-k', join(mailbox, 'lock'), 'sleep', '1'])
  t.after(() => [bystander, holder].forEach(child => child.kill('SIGKILL')))
  writeFileSync(join(mailbox, 'listener'), `${bystander.pid} 1\n`)
  await sleep(300)
  start('listen', { env: { ORCA_MAIL_WAIT_MS: '1000' } })
  await until(() => calls().length > 0)
  assert.equal(bystander.signalCode, null)
  assert.equal(isGone(bystander.pid), false)
})

const scriptedOrca = (dir, body) =>
  executable(
    join(dir, 'orca'),
    `#!/bin/bash
echo "$*" >> "$FAKE_DIR/calls"
n=$(wc -l < "$FAKE_DIR/calls")
${body}
`
  )

const NO_MAIL = `echo '{"ok":true,"result":{"messages":[]}}'`

test('failures that are not in a row do not stop the listener', async t => {
  const { dir, start, calls } = session(t)
  scriptedOrca(dir, `case $((n)) in 1 | 2 | 4 | 5) exit 1 ;; esac\nsleep 0.1\n${NO_MAIL}`)
  const listener = start('listen')
  await until(() => calls().length > 6)
  assert.equal(listener.exitCode, null)
})

test('mail printed by a check that then failed is delivered', async t => {
  const { dir, run } = session(t)
  const answer = JSON.stringify({ ok: true, result: { messages: [message(1, { type: 'question' })] } })
  scriptedOrca(dir, `[ $((n)) -eq 1 ] && echo '${answer}'\nexit 1`)
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /subject 1/)
})

test('an announcement only covers the first check after it', async t => {
  const { start, receive, stored, calls } = session(t)
  const listener = start('listen', { input: typed('You have 1 orchestration message.') })
  await until(() => calls().length > 1)
  receive(message(1))
  await until(() => stored().length === 1)
  assert.match(stored()[0], /-wait$/)
  assert.equal(listener.exitCode, null)
})

test('a takeover signal while the mail prints does not lose what was printed', async t => {
  const { dir, start, receive, isListening, listenerPid } = session(t)
  executable(
    join(dir, 'cat'),
    `#!/bin/bash
case "$1" in */taken-*) touch "$FAKE_DIR/printing"; sleep 0.3 ;; esac
exec /bin/cat "$@"
`
  )
  receive(message(1, { type: 'question' }), message(2, { type: 'question' }))
  const listener = start('listen')
  await until(() => existsSync(join(dir, 'printing')))
  process.kill(listenerPid(), 'SIGTERM')
  const { code, stderr } = await listener.done
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /subject 1[\s\S]*subject 2/)
  assert.equal(isListening(), false)
})

test('the last wake-up takes all the mail, however large', async t => {
  const { mailbox, receive, run, stored } = session(t)
  mkdirSync(mailbox, { recursive: true })
  writeFileSync(join(mailbox, 'wakes'), '4\n')
  const body = 'x'.repeat(7_900)
  receive(...Array.from({ length: 15 }, (_, index) => message(index + 100, { type: 'question', body })))
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.equal(stderr.match(/subject \d+/g).length, 15)
  assert.deepEqual(stored(), [])
})

const answerWith = (...messages) => `echo '${JSON.stringify({ ok: true, result: { messages } })}'`

for (const [what, script] of [
  ['printed by a check that failed', `${answerWith(message(1))}\nexit 1`],
  ['that arrives after a check failed', `[ $((n)) -eq 1 ] && exit 1\n${answerWith(message(1))}`]
]) {
  test(`an announced status ${what} still wakes Claude`, async t => {
    const { dir, run } = session(t)
    scriptedOrca(dir, script)
    const { code, stderr } = await run('listen', { input: typed('You have 1 orchestration message.') })
    assert.equal(code, WAKE_CLAUDE)
    assert.match(stderr, /subject 1/)
  })
}

test('mail from the last failing check wakes Claude before the listener gives up', async t => {
  const { dir, run, calls } = session(t)
  scriptedOrca(dir, `[ $((n)) -eq 3 ] && ${answerWith(message(1, { type: 'question' }))}\nexit 1`)
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /subject 1/)
  assert.equal(calls().length, 3)
})

test('an announcement is used up by a failed check that printed mail', async t => {
  const { dir, start, run, calls, stored } = session(t)
  scriptedOrca(
    dir,
    `[ $((n)) -eq 1 ] && { ${answerWith(message(1))}; exit 1; }
[ $((n)) -eq 2 ] && ${answerWith(message(2))} && exit 0
sleep 0.1
${NO_MAIL}`
  )
  const listener = start('listen', { input: typed('You have 1 orchestration message.'), env: { ORCA_MAIL_RETRY_SECONDS: '2' } })
  await until(() => stored().length === 1)
  await run('deliver')
  await until(() => calls().length > 2)
  assert.match(stored().join(), /msg_2-wait$/)
  assert.equal(listener.exitCode, null)
})

test('mail cut off by a failed check is kept before the next check overwrites it', async t => {
  const { dir, run } = session(t)
  scriptedOrca(dir, `[ $((n)) -eq 1 ] && { printf '{"result":{"messages":[{"subject":"cut off'; exit 1; }\n${NO_MAIL}`)
  const { code, stderr } = await run('listen')
  assert.equal(code, WAKE_CLAUDE)
  assert.match(stderr, /cut off/)
})
