import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { once } from 'node:events'
import { HOOKS_DIR } from './hooks.mjs'
import { commandPreview, elapsedSeconds, runawayShells } from './hooks/orphan-shells.mjs'

const HOOK = join(HOOKS_DIR, 'orphan-shells.mjs')
const HOME = '/Users/someone'
const SNAPSHOT = `${HOME}/.claude/shell-snapshots/snapshot-zsh-1-abc.sh`
const BUSY_LOOP = `/bin/zsh -c source ${SNAPSHOT} 2>/dev/null || true && eval 'for j in $(seq 10); do (while :; do :; done) & done'`

const psLine = ({ pid = 4242, ppid = 1, cpu = 80, elapsed = '05:05:01', command = BUSY_LOOP } = {}) =>
  `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${cpu} ${elapsed} ${command}`

const pidsOf = psOutput => runawayShells(psOutput).map(({ pid }) => pid)

const toolCommand = (home, script) =>
  `/bin/zsh -c source ${home}/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && \\builtin setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval '${script}' < /dev/null && pwd -P >| /tmp/claude-1-cwd`

const spawnVictim = t => {
  const child = spawn('sleep', ['60'], { stdio: 'ignore' })
  t.after(() => child.kill('SIGKILL'))
  return { pid: child.pid, exited: once(child, 'exit') }
}

const deadPid = () => spawnSync('true').pid

const sandbox = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orphan-shells-'))
  const home = join(dir, 'home')
  const stubPs = script => writeFileSync(join(dir, 'ps'), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  const listPs = (...lines) => stubPs(`cat <<'PS'\n${lines.join('\n')}\nPS`)
  const runHook = (hook = HOOK) =>
    spawnSync(process.execPath, [hook], {
      encoding: 'utf8',
      env: { HOME: home, PATH: [dir, '/bin', '/usr/bin'].join(delimiter) },
      input: '{}'
    })
  return { dir, home, stubPs, listPs, runHook }
}

const messageOf = ({ status, stdout }) => {
  assert.equal(status, 0)
  return JSON.parse(stdout).systemMessage
}

test('elapsed time reads every ps format', () => {
  assert.equal(elapsedSeconds('00:42'), 42)
  assert.equal(elapsedSeconds('12:00'), 720)
  assert.equal(elapsedSeconds('05:05:01'), 18_301)
  assert.equal(elapsedSeconds('10-10:34:04'), 10 * 86_400 + 38_044)
})

test('an orphaned Claude tool shell burning CPU for over ten minutes is a runaway', () => {
  assert.deepEqual(pidsOf(psLine()), [4242])
})

test('a bash tool shell is caught too', () => {
  const command = `/bin/bash -c source ${HOME}/.claude/shell-snapshots/snapshot-bash-1.sh && eval 'yes > /dev/null'`
  assert.deepEqual(pidsOf(psLine({ command })), [4242])
})

test('a shell that still has its Claude parent is left alone', () => {
  assert.deepEqual(pidsOf(psLine({ ppid: 3107 })), [])
})

test('an orphaned shell that is idle is left alone', () => {
  assert.deepEqual(pidsOf(psLine({ cpu: 0.3 })), [])
})

test('an orphaned shell younger than ten minutes is left alone', () => {
  assert.deepEqual(pidsOf(psLine({ elapsed: '09:59' })), [])
  assert.deepEqual(pidsOf(psLine({ elapsed: '10:00' })), [4242])
})

test('a busy orphan that is not a Claude tool shell is left alone', () => {
  assert.deepEqual(pidsOf(psLine({ command: '/usr/bin/node server.js' })), [])
  assert.deepEqual(pidsOf(psLine({ command: '/bin/zsh -c source /tmp/.claude/shell-snapshots/x.sh' })), [])
  assert.deepEqual(pidsOf(psLine({ command: '/System/Library/fseventsd' })), [])
})

test('only the runaways in a mixed listing are picked', () => {
  const listing = [
    psLine({ pid: 1, ppid: 0, command: '/sbin/launchd' }),
    psLine({ pid: 333, cpu: 116.6, elapsed: '10-10:34:04', command: '/System/Library/fseventsd' }),
    psLine({ pid: 44785 }),
    psLine({ pid: 44786 }),
    psLine({ pid: 50000, ppid: 777 }),
    'garbage line'
  ].join('\n')
  assert.deepEqual(pidsOf(listing), [44785, 44786])
})

test('the CPU floor is fifty percent', () => {
  assert.deepEqual(pidsOf(psLine({ cpu: 49.9 })), [])
  assert.deepEqual(pidsOf(psLine({ cpu: 50 })), [4242])
})

test('a locale that prints a decimal comma still reads the CPU', () => {
  assert.deepEqual(pidsOf(psLine({ cpu: '99,3' })), [4242])
  assert.deepEqual(pidsOf(psLine({ cpu: '2,7' })), [])
})

test('a custom config directory and a quoted or spaced path still match', () => {
  for (const home of ['/Users/someone/.config/claude', "'/Users/some one/.claude'", '/Users/some\\ one/.claude', '"/Users/someone/R&D | more/.claude"', "'/Users/it'\\''s; a/.claude'", '"/Users/x\\";y/.claude"', '/Users/a$/.claude']) {
    const command = `/bin/zsh -c source ${home}/shell-snapshots/snapshot-zsh-1.sh && eval 'yes'`
    assert.deepEqual(pidsOf(psLine({ command })), [4242], home)
  }
})

test('a command that only mentions a snapshot after another command is left alone', () => {
  for (const separator of ['; ', ';', ' && ', '&&', ' || ', '|', '&', ' ', '<', '>']) {
    const command = `/bin/zsh -c source ~/.zshrc${separator}${SNAPSHOT}`
    assert.deepEqual(pidsOf(psLine({ command })), [], separator)
  }
})

test('a snapshot named after the sourced file has ended is left alone', () => {
  for (const sourced of ['"foo\\"bar";cat "', '~/.zshrc\\012', "$'a\\'';cat '", '$(', '${x:-', '$[', '$"', '`']) {
    const command = `/bin/zsh -c source ${sourced}${SNAPSHOT}"'`
    assert.deepEqual(pidsOf(psLine({ command })), [], sourced)
  }
})

test('an idle orphaned shell whose descendants burn CPU is a runaway, with its whole tree', () => {
  const listing = [
    psLine({ pid: 10, cpu: 0 }),
    psLine({ pid: 11, ppid: 10, cpu: 50.1, elapsed: '00:01', command: 'yes' }),
    psLine({ pid: 12, ppid: 10, cpu: 0, command: 'sh' }),
    psLine({ pid: 13, ppid: 12, cpu: 0.2, command: 'yes' }),
    psLine({ pid: 14, ppid: 999, cpu: 99, command: 'unrelated' })
  ].join('\n')
  const [shell, ...others] = runawayShells(listing)

  assert.deepEqual(others, [])
  assert.equal(shell.pid, 10)
  assert.equal(shell.cpu, 50.3)
  assert.deepEqual(shell.descendants.map(({ pid }) => pid), [11, 12, 13])
})

test('the busy children of a shell that still has its Claude parent are left alone', () => {
  const listing = [psLine({ pid: 10, ppid: 3107, cpu: 0 }), psLine({ pid: 11, ppid: 10, cpu: 99 })]
  assert.deepEqual(pidsOf(listing.join('\n')), [])
})

test('the preview is the command alone, with or without a stdin redirect', () => {
  const command = toolCommand(HOME, 'yes')
  assert.equal(commandPreview(command), "'yes'")
  assert.equal(commandPreview(command.replace(' < /dev/null', '')), "'yes'")
  assert.equal(commandPreview('/bin/zsh -c source x.sh'), '/bin/zsh -c source x.sh')
})

test('the hook signals a runaway, previews the command it ran, and stays quiet when there is none', async t => {
  const victim = spawnVictim(t)
  const { home, listPs, runHook } = sandbox()

  listPs(psLine({ pid: victim.pid, command: toolCommand(home, 'for i in 1 2; do :; done\\012wait') }))
  const message = messageOf(runHook())
  const [, signal] = await victim.exited

  assert.equal(signal, 'SIGTERM')
  assert.equal(
    message,
    `Sent SIGTERM to 1 orphaned Claude shell burning CPU:\n${victim.pid} (80% CPU): 'for i in 1 2; do :; done\\012wait'`
  )

  listPs(psLine({ pid: victim.pid, cpu: 0 }))
  const quiet = runHook()
  assert.equal(quiet.status, 0)
  assert.equal(quiet.stdout, '')
})

test('the hook reports only the shells it could signal, with each preview cut at 120 characters', async t => {
  const victims = [spawnVictim(t), spawnVictim(t)]
  const gone = deadPid()
  const { home, listPs, runHook } = sandbox()
  const script = 'x'.repeat(500)

  listPs(...[gone, ...victims.map(({ pid }) => pid)].map(pid => psLine({ pid, command: toolCommand(home, script) })))
  const [header, ...lines] = messageOf(runHook()).split('\n')
  await Promise.all(victims.map(({ exited }) => exited))

  assert.equal(header, 'Sent SIGTERM to 2 orphaned Claude shells burning CPU:')
  assert.deepEqual(lines, victims.map(({ pid }) => `${pid} (80% CPU): '${'x'.repeat(119)}`))
})

test('a ps that fails leaves the hook silent and successful', () => {
  const { stubPs, runHook } = sandbox()
  stubPs('exit 1')
  const { status, stdout, stderr } = runHook()
  assert.deepEqual([status, stdout, stderr], [0, '', ''])
})

test('the hook still runs from a symlinked path with a space in it', async t => {
  const victim = spawnVictim(t)
  const { dir, home, listPs, runHook } = sandbox()
  const spaced = join(dir, 'my dotfiles')
  mkdirSync(spaced)
  copyFileSync(HOOK, join(spaced, 'orphan-shells.mjs'))

  listPs(psLine({ pid: victim.pid, command: toolCommand(home, 'yes') }))
  assert.match(messageOf(runHook(join(spaced, 'orphan-shells.mjs'))), /^Sent SIGTERM to 1 /)
  await victim.exited
})

test('the hook signals the shell and its descendants, even when the shell is already gone', async t => {
  const children = [spawnVictim(t), spawnVictim(t)]
  const gone = deadPid()
  const { home, listPs, runHook } = sandbox()

  listPs(
    psLine({ pid: gone, cpu: 0, command: toolCommand(home, 'wait') }),
    psLine({ pid: children[0].pid, ppid: gone, command: 'yes' }),
    psLine({ pid: children[1].pid, ppid: children[0].pid, cpu: 0, command: 'sleep 60' })
  )
  const message = messageOf(runHook())
  const signals = await Promise.all(children.map(async ({ exited }) => (await exited)[1]))

  assert.deepEqual(signals, ['SIGTERM', 'SIGTERM'])
  assert.equal(message, `Sent SIGTERM to 1 orphaned Claude shell burning CPU:\n${gone} (80% CPU, 2 descendants): 'wait'`)
})

test('a single descendant is named in the singular', async t => {
  const [shell, child] = [spawnVictim(t), spawnVictim(t)]
  const { home, listPs, runHook } = sandbox()

  listPs(
    psLine({ pid: shell.pid, command: toolCommand(home, 'wait') }),
    psLine({ pid: child.pid, ppid: shell.pid, cpu: 0, command: 'sleep 60' })
  )
  assert.match(messageOf(runHook()), /\(80% CPU, 1 descendant\): 'wait'$/)
  await Promise.all([shell.exited, child.exited])
})

test('importing the module from an inline script runs nothing', () => {
  const script = `import(${JSON.stringify(HOOK)}).then(() => console.log('imported'))`
  const { status, stdout } = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', input: '' })
  assert.deepEqual([status, stdout], [0, 'imported\n'])
})
