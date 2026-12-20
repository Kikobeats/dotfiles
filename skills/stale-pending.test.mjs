import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOOKS_DIR } from './hooks.mjs'

const HOOK = join(HOOKS_DIR, 'stale-pending.mjs')
const SESSION = '11111111-2222-3333-4444-555555555555'
const PR = 'https://github.com/o/r/pull/7'
const MINUTE_MS = 60_000
const ago = minutes => new Date(Date.now() - minutes * MINUTE_MS).toISOString()

const prompt = (content = 'fix it', extra = {}) => ({ type: 'user', entrypoint: 'cli', timestamp: ago(60), message: { content }, ...extra })
const call = (command, { id = 'toolu_1', minutes = 10 } = {}) => ({
  type: 'assistant',
  entrypoint: 'cli',
  timestamp: ago(minutes),
  message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }
})
const result = (id = 'toolu_1', isError = false, minutes = 10) => ({
  type: 'user',
  entrypoint: 'cli',
  timestamp: ago(minutes),
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'out', is_error: isError }] }
})
const ran = (command, options = {}) => [call(command, options), result(options.id, false, options.minutes)]
const feedback = reason => ({ type: 'user', isMeta: true, timestamp: ago(5), message: { content: `Stop hook feedback:\n${reason}` } })

const session = ({ entries = ran('gh pr create --fill'), writtenMinutesAgo, subagentEntries, report, input = {}, transcript } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'stale-pending-'))
  const path = join(dir, `${SESSION}.jsonl`)
  const outputFile = join(dir, 'task.output')
  if (report !== undefined) writeFileSync(outputFile, report)
  const all = [prompt(), ...entries]
  writeFileSync(path, transcript ?? `${all.map(entry => JSON.stringify(entry)).join('\n').replaceAll('OUTPUT_FILE', outputFile)}\n`)
  if (subagentEntries) {
    mkdirSync(join(dir, SESSION, 'subagents'), { recursive: true })
    writeFileSync(join(dir, SESSION, 'subagents', 'agent-1.jsonl'), subagentEntries.map(entry => JSON.stringify(entry)).join('\n'))
  }
  if (writtenMinutesAgo !== undefined) {
    mkdirSync(join(dir, 'pending'))
    const pending = join(dir, 'pending', `${SESSION}.md`)
    writeFileSync(pending, '# chat\n')
    const at = new Date(Date.now() - writtenMinutesAgo * MINUTE_MS)
    utimesSync(pending, at, at)
  }
  const { status, stdout, stderr } = spawnSync(process.execPath, [HOOK], {
    encoding: 'utf8',
    env: { CLAUDE_CONFIG_DIR: dir },
    input: typeof input === 'string' ? input : JSON.stringify({ session_id: SESSION, transcript_path: path, stop_hook_active: false, ...input })
  })
  assert.equal(status, 0, stderr)
  return stdout ? JSON.parse(stdout) : null
}

test('a change after the list was written blocks, naming the file and the change', () => {
  const { decision, reason } = session({ writtenMinutesAgo: 30 })
  assert.equal(decision, 'block')
  assert.match(reason, new RegExp(`${SESSION}\\.md is older than`))
  assert.match(reason, /rewrite it now.*\[pending-stale toolu_1\]$/)
})

test('a missing list is stale only when there is a change', () => {
  assert.match(session().reason, /does not exist/)
  assert.equal(session({ entries: ran('gh pr view 7') }), null)
  assert.equal(session({ entries: [] }), null)
})

test('a list written after the change is fresh', () => {
  assert.equal(session({ writtenMinutesAgo: 1 }), null)
})

test('a list written while the changing command was still running is fresh', () => {
  const entries = [call('gh pr merge 7', { minutes: 10 }), result('toolu_1', false, 2)]
  assert.equal(session({ entries, writtenMinutesAgo: 5 }), null)
})

const CHANGES = [
  'git push && gh pr create --fill',
  'git push\ngh pr create --fill',
  'cd /x\n\tglab mr merge 5',
  'gh -R o/r pr merge 7 --squash',
  'gh pr \\\n  close 7',
  'gh pr reopen 7',
  'cd /x; gh issue create -t a -b b',
  'gh issue close 3',
  'gh issue reopen 3',
  'glab mr create --fill --yes',
  'glab mr merge 5 -R g/n --squash',
  'glab mr accept 5',
  'glab issue close 3',
  'GH_TOKEN=x gh pr merge 7',
  'url=$(gh pr create --fill)',
  'url="$(gh pr create --fill)"',
  "gh pr create --body \"$(cat <<'EOF'\nit's done; \"quoted\nEOF\n)\"",
  'if true; then gh pr merge 7; fi',
  'gh api repos/o/r/pulls -X POST -f title=a',
  'gh api repos/o/r/issues -f title=a',
  'gh api -X PUT repos/o/r/pulls/7/merge',
  'gh api repos/o/r/issues/3 --method=PATCH -f state=closed',
  "gh api 'repos/o/r/pulls/7' -XPATCH -f state=closed",
  'glab api -X PUT projects/1/merge_requests/5/merge',
  'glab api -X PUT projects/1/merge_requests/5 -f state_event=close',
  'glab api projects/g%2Fn/issues -f title=a',
  'gh pr revert 7',
  "# it's done\ngh pr merge 7 -b 'x'",
  'url="`gh pr create --fill`"',
  'x="$(gh pr create --title "a b" --body "$(cat f)")"',
  'x="$( (gh pr create) 2>&1 )"',
  'timeout 60 gh pr merge 7',
  'sudo -u me gh pr close 7',
  'echo 7 | xargs -I {} gh pr close {}',
  'env GH_TOKEN=x gh pr merge 7',
  '/opt/homebrew/bin/gh pr merge 7',
  'gh api -X PUT repos/o/r/pulls/$pr/merge',
  'gh api repos/o/r/issues/${N} -X PATCH -f state=closed',
  'gh api -X=PUT repos/o/r/pulls/7/merge',
  'glab api -X PUT "projects/1/merge_requests/5?state_event=close"',
  'cat <<<EOF\ngh pr merge 7\nEOF'
]

for (const command of CHANGES) {
  test(`counts as a change: ${command}`, () => {
    assert.equal(session({ entries: ran(command) })?.decision, 'block')
  })
}

const READS = [
  'gh pr view 7',
  'gh pr list --state merged',
  'gh pr checks 7 --watch',
  'gh pr comment 7 -b "please merge"',
  'gh pr create --help',
  'echo "gh pr create"',
  "grep -r 'gh pr merge' .",
  'rg "x; gh issue close 3" notes',
  "cat > a.md <<'EOF'\ngh pr create\nEOF",
  'gh api repos/o/r/pulls',
  'gh api repos/o/r/pulls/7 --jq .state',
  'gh api -X GET repos/o/r/issues -f state=all',
  'gh api repos/o/r/issues/3/comments -f body=hi',
  'gh api -X PATCH repos/o/r/pulls/7 -F body=@body.md',
  'glab api -X PUT projects/1/merge_requests/5 --input body.json',
  'gh api repos/o/r/pulls/7/comments/9/replies -f body=hi',
  'git merge origin/master',
  'gh pr create -h',
  'gh pr create --dry-run',
  'gh pr create --web',
  'gh issue create -w',
  'gh pr merge 7 --disable-auto',
  'ls # then; gh pr merge 7',
  'echo "$(date); gh pr create"',
  'echo "\\`gh pr create\\`"',
  'cat <<\\EOF\ngh pr create\nEOF',
  "cat <<'END-OF'\ngh pr create\nEND-OF",
  'xargs grep -l pattern',
  'timeout 60 gh pr view 7'
]

for (const command of READS) {
  test(`is not a change: ${command}`, () => {
    assert.equal(session({ entries: ran(command) }), null)
  })
}

test('a failed or rejected call is not a change', () => {
  assert.equal(session({ entries: [call('gh pr merge 7'), result('toolu_1', true)] }), null)
})

const notification = (summary, extra = '') =>
  `<task-notification>\n<task-id>btask1</task-id>\n<output-file>OUTPUT_FILE</output-file>\n<status>completed</status>\n<summary>${summary}</summary>\n${extra}</task-notification>`
const watchDone = notification('Background command "Watch the PR" completed (exit code 0)')
const delivered = content => [{ type: 'user', entrypoint: 'cli', origin: { kind: 'task-notification' }, timestamp: ago(10), message: { content } }]

test('a background watch that reports merged or closed is a change', () => {
  for (const report of [`${PR} MERGED\n`, `${PR} CLOSED\n`, 'r#7 merged\n', 'merged\n']) {
    assert.match(session({ entries: delivered(watchDone), report }).reason, /\[pending-stale btask1-[0-9a-f]{12}\]/, report)
  }
})

test('a watch notification delivered in the middle of a turn counts too', () => {
  const entries = [{ type: 'attachment', timestamp: ago(10), attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: watchDone } }]
  assert.ok(session({ entries, report: `${PR} MERGED\n` }))
})

test('a monitor event that reports a merge is a change', () => {
  const content = notification('Monitor "watch" stream ended', `<event>${PR} MERGED</event>\n`)
  assert.ok(session({ entries: delivered(content) }))
})

const monitorEvent = (line, id) => delivered(notification('Monitor event: "watch"', `<event>${line}</event>\n`)).map(entry => ({ ...entry, timestamp: ago(id) }))

test('a watch that repeats its report is one change, and another report from it is a new one', () => {
  const first = session({ entries: monitorEvent(`${PR} MERGED`, 10) })
  const repeated = [...monitorEvent(`${PR} MERGED`, 10), feedback(first.reason), ...monitorEvent(`${PR} MERGED`, 1)]
  assert.equal(session({ entries: repeated }), null)
  assert.ok(session({ entries: [...repeated, ...monitorEvent('o/r#8 merged', 0)] }))
})

test('the end of a monitor does not report its earlier events again', () => {
  const ended = delivered(notification('Monitor "watch" stream ended'))
  assert.equal(session({ entries: ended, report: `${PR} MERGED\n` }), null)
})

test('a notification the user queued by hand is not a change', () => {
  const entries = [{ type: 'attachment', timestamp: ago(10), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: watchDone } }]
  assert.equal(session({ entries, report: `${PR} MERGED\n` }), null)
})

test('a watch that ends still open, an agent report and a typed copy are not changes', () => {
  assert.equal(session({ entries: delivered(watchDone), report: `${PR} OPEN\n` }), null)
  assert.equal(session({ entries: delivered(watchDone), report: 'Tests passed, branches merged cleanly\n' }), null)
  assert.equal(session({ entries: delivered(watchDone) }), null)
  assert.equal(session({ entries: delivered(notification('Agent "x" finished', `<event>${PR} MERGED</event>\n`)) }), null)
  assert.equal(session({ entries: [prompt(watchDone, { timestamp: ago(10) })], report: `${PR} MERGED\n` }), null)
})

test('a change made by a subagent of this session counts', () => {
  assert.ok(session({ entries: [], subagentEntries: ran('gh pr create'), writtenMinutesAgo: 30 }))
})

test('it never blocks while already continuing from a stop hook', () => {
  assert.equal(session({ input: { stop_hook_active: true } }), null)
})

test('each change is raised once, and the next change is raised again', () => {
  const first = session({ writtenMinutesAgo: 30 })
  const ignored = [...ran('gh pr create'), feedback(first.reason)]
  assert.equal(session({ entries: ignored, writtenMinutesAgo: 30 }), null)
  const later = [...ignored, ...ran('gh pr merge 7', { id: 'toolu_2', minutes: 1 })]
  assert.match(session({ entries: later, writtenMinutesAgo: 30 }).reason, /\[pending-stale toolu_2\]/)
})

test('the blocking error attachment alone also counts as raised', () => {
  const attachment = { type: 'attachment', timestamp: ago(5), attachment: { type: 'hook_blocking_error', blockingError: { blockingError: 'x [pending-stale toolu_1]' } } }
  assert.equal(session({ entries: [...ran('gh pr create'), attachment] }), null)
})

test('a marker that only shows up in tool output does not silence it', () => {
  const printed = { type: 'user', timestamp: ago(5), message: { content: [{ type: 'tool_result', tool_use_id: 'z', content: '[pending-stale toolu_1]' }] } }
  assert.ok(session({ entries: [...ran('gh pr create'), printed] }))
})

test('it is silent for sub-agents, headless runs and review sessions', () => {
  assert.equal(session({ input: { agent_id: 'a1' } }), null)
  assert.equal(session({ entries: ran('gh pr merge 7').map(entry => ({ ...entry, entrypoint: 'sdk-cli' })) }), null)
  const review = prompt(`<command-message>microlink-loop-review</command-message>\n<command-name>/microlink-loop-review</command-name>\n<command-args>${PR}</command-args>`)
  const transcript = [prompt('<command-name>/model</command-name>'), review, ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n')
  assert.equal(session({ transcript }), null)
})

test('a review session stays silent whatever local command came before the review', () => {
  for (const command of ['goal', 'mcp', 'plugin', 'compact', 'resume']) {
    const local = prompt(`<command-name>/${command}</command-name>`)
    const review = prompt('<command-message>loop-review</command-message>\n<command-name>/loop-review</command-name>')
    const transcript = [local, review, ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n')
    assert.equal(session({ transcript }), null, command)
  }
})

test('a working session that runs a review later is still held to the rule', () => {
  const later = prompt('<command-name>/microlink-loop-review</command-name>')
  assert.ok(session({ entries: [later, ...ran('gh pr merge 7')] }))
})

test('it fails open on anything it cannot read', () => {
  assert.equal(session({ input: 'not json' }), null)
  assert.equal(session({ input: 'null' }), null)
  assert.equal(session({ input: { transcript_path: '/nonexistent.jsonl' } }), null)
  assert.equal(session({ input: { transcript_path: undefined } }), null)
  assert.equal(session({ input: { session_id: '../../etc' } }), null)
  assert.equal(session({ transcript: '\u0000\u0001 garbage "name":"Bash" gh pr create\n{"half":' }), null)
})

test('a change is found across read chunks, beyond lines larger than a chunk', () => {
  const huge = { type: 'attachment', timestamp: ago(8), blob: 'x'.repeat(9 * 1024 * 1024) }
  assert.ok(session({ entries: [...ran('gh pr create'), huge], writtenMinutesAgo: 30 }))
  assert.ok(session({ entries: [...ran('gh pr create'), huge] }))
  assert.equal(session({ entries: [...ran('gh pr create'), huge], writtenMinutesAgo: 9 }), null)
})

test('a call split between two read chunks is still found', () => {
  const lines = [prompt(), ...ran('gh pr create')].map(entry => JSON.stringify(entry))
  const chunkBytes = 4 * 1024 * 1024
  const afterCall = `${lines[2]}\n`.length
  const padding = 'x'.repeat(chunkBytes - afterCall - Math.floor(lines[1].length / 2) - 1)
  assert.ok(session({ transcript: `${lines.join('\n')}\n${padding}\n` }))
})
