import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { HOOKS_DIR } from './hooks.mjs'

const HOOK = join(HOOKS_DIR, 'unwatched-prs.mjs')
const PR = 'https://github.com/microlinkhq/www/pull/122'
const MR = 'https://gitlab.com/microlink/api/-/merge_requests/2347'
const HEAD = 'a1b2c3d4'
const DAY_MS = 24 * 60 * 60 * 1000
const ago = ms => new Date(Date.now() - ms).toISOString()
const CALLED_AT = ago(DAY_MS)
const CREATED_AT = ago(DAY_MS - 3000)

const OPEN_PR = { state: 'OPEN', isDraft: false, headRefOid: HEAD, createdAt: CREATED_AT }
const OPEN_MR = { state: 'opened', draft: false, sha: HEAD, created_at: CREATED_AT }

const createCall = (command, { id = 'call', timestamp = CALLED_AT } = {}) => ({
  type: 'assistant',
  timestamp,
  message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }
})
const output = (text, id = 'call') => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] }
})
const OPENED_PR = [createCall('git push && gh pr create --fill'), output(`${PR}\n`)]
const OPENED_MR = [createCall('glab mr create --fill --yes'), output(`!2347\n ${MR}\n`)]

const jsonl = entries => entries.map(entry => JSON.stringify(entry)).join('\n')

const stop = ({ entries = OPENED_PR, subagentEntries = [], workflowEntries = [], gh = OPEN_PR, glab = OPEN_MR, ...input }) => {
  const dir = mkdtempSync(join(tmpdir(), 'unwatched-prs-'))
  for (const [name, reply] of Object.entries({ gh, glab })) {
    const script = reply ? `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(reply)}\nJSON\n` : '#!/bin/sh\nexit 1\n'
    writeFileSync(join(dir, name), script, { mode: 0o755 })
  }
  const transcript = join(dir, 'session.jsonl')
  writeFileSync(transcript, jsonl(entries))
  mkdirSync(join(dir, 'session', 'subagents', 'workflows', 'run-1'), { recursive: true })
  writeFileSync(join(dir, 'session', 'subagents', 'workflows', 'run-1', 'agent-1.jsonl'), jsonl(workflowEntries))
  symlinkSync(join(dir, 'deleted.jsonl'), join(dir, 'session', 'subagents', 'agent-0.jsonl'))
  writeFileSync(join(dir, 'session', 'subagents', 'agent-1.jsonl'), jsonl(subagentEntries))
  const { status, stdout, stderr } = spawnSync(process.execPath, [HOOK], {
    encoding: 'utf8',
    env: { PATH: [dir, '/bin', '/usr/bin'].join(delimiter) },
    input: JSON.stringify({ transcript_path: transcript, background_tasks: [], session_crons: [], ...input })
  })
  assert.equal(status, 0, stderr)
  return stdout ? JSON.parse(stdout) : null
}

test('a pull request this session opened, open with nothing watching it, keeps the session going', () => {
  const { decision, reason } = stop({})
  assert.equal(decision, 'block')
  assert.match(reason, new RegExp(`${PR} at ${HEAD}`))
})

test('a GitLab merge request is held to the same rule', () => {
  assert.match(stop({ entries: OPENED_MR }).reason, new RegExp(`${MR} at ${HEAD}`))
})

test('a pull request opened by one of its subagents belongs to the session', () => {
  assert.match(stop({ entries: [], subagentEntries: OPENED_MR }).reason, new RegExp(`${MR} at ${HEAD}`))
})

test('a pull request opened by a workflow agent belongs to the session', () => {
  assert.ok(stop({ entries: [], workflowEntries: OPENED_PR }))
})

test('two pull requests opened in one session are both raised', () => {
  const second = [createCall('glab mr create', { id: 'second' }), output(MR, 'second')]
  const { reason } = stop({ entries: [...OPENED_PR, ...second] })
  assert.match(reason, new RegExp(PR))
  assert.match(reason, new RegExp(MR))
})

test('a pull request opened more than three days ago is parked, not forgotten', () => {
  const entries = [createCall('gh pr create', { timestamp: ago(4 * DAY_MS) }), output(PR)]
  assert.equal(stop({ entries, gh: { ...OPEN_PR, createdAt: ago(4 * DAY_MS) } }), null)
})

test('a background task or a scheduled wakeup that names the pull request lets the session rest', () => {
  assert.equal(stop({ background_tasks: [{ type: 'shell', command: `gh pr view ${PR}` }] }), null)
  assert.equal(stop({ background_tasks: [{ type: 'subagent', description: 'Review www#122' }] }), null)
  assert.equal(stop({ background_tasks: [{ type: 'monitor', command: 'for p in www:122 skills:67; do snap; done' }] }), null)
  assert.equal(stop({ background_tasks: [{ type: 'shell', command: 'gh pr checks 122 -R microlinkhq/www --watch' }] }), null)
  assert.equal(stop({ background_tasks: [{ type: 'shell', command: 'gh pr checks --watch 122 --repo=microlinkhq/www' }] }), null)
  assert.equal(stop({ entries: OPENED_MR, background_tasks: [{ type: 'shell', command: 's=$(glab mr view 2347 -R https://gitlab.com/microlink/api -F json | jq -r .state)' }] }), null)
  assert.equal(stop({ entries: OPENED_MR, background_tasks: [{ type: 'shell', command: 'until x; do\n glab mr view 2347 -R microlink/api; done' }] }), null)
  assert.equal(stop({ session_crons: [{ schedule: '*/5 * * * *', prompt: 'check www#122' }] }), null)
})

test('a dev server, or a watch on another number that contains this one, is not a watch', () => {
  assert.ok(stop({ background_tasks: [{ type: 'shell', command: 'pnpm dev --port 8000' }] }))
  assert.ok(stop({ background_tasks: [{ type: 'shell', command: 'gh pr view 1220 -R microlinkhq/www' }] }))
  assert.ok(stop({ background_tasks: [{ type: 'shell', command: 'gh pr view 9122 -R microlinkhq/www' }] }))
  assert.ok(stop({ background_tasks: [{ type: 'shell', command: 'glab mr view 122 -R microlink/api' }] }))
  assert.ok(stop({ background_tasks: [{ type: 'shell', command: 'gh pr view https://github.com/someone/www/pull/122' }] }))
  assert.ok(stop({ background_tasks: [{ type: 'subagent', description: 'Review someone/www#122' }] }))
  assert.ok(stop({ background_tasks: [{ type: 'shell', command: 'gh pr view https://github.com/microlinkhq/www/pull/7; sleep 122' }] }))
  assert.ok(stop({ background_tasks: [{ type: 'shell', command: 'gh pr view 122 -R microlinkhq/api; gh pr view 7 -R microlinkhq/www' }] }))
  assert.ok(stop({ background_tasks: [{ type: 'shell', command: 'glab mr view 122 -R group/microlinkhq/www' }] }))
})

test('merged, closed and draft pull requests need no watch', () => {
  assert.equal(stop({ gh: { ...OPEN_PR, state: 'MERGED' } }), null)
  assert.equal(stop({ gh: { ...OPEN_PR, isDraft: true } }), null)
  assert.equal(stop({ entries: OPENED_MR, glab: { ...OPEN_MR, state: 'merged' } }), null)
  assert.equal(stop({ entries: OPENED_MR, glab: { ...OPEN_MR, draft: true } }), null)
})

test('a pull request the session only mentions is left alone', () => {
  assert.equal(stop({ entries: [createCall(`gh pr view ${PR}`), output(PR)] }), null)
  assert.equal(stop({ entries: [createCall('echo "pr create"'), output(PR)] }), null)
  assert.equal(stop({ entries: [createCall('gh pr create'), output('failed'), output(PR, 'another call')] }), null)
  const parallel = { type: 'user', message: { content: [...output(PR, 'other').message.content, ...output('failed').message.content] } }
  assert.equal(stop({ entries: [createCall('gh pr create'), parallel] }), null)
})

test('a pull request older than the call that printed it was opened by someone else', () => {
  const search = [createCall('grep -r "gh pr create" notes'), output(PR)]
  assert.equal(stop({ entries: search, gh: { ...OPEN_PR, createdAt: ago(2 * DAY_MS) } }), null)
})

test('each commit is raised once, and a new commit is raised again', () => {
  const raised = { type: 'user', isMeta: true, message: { content: `Stop hook feedback: ${PR} at ${HEAD}` } }
  assert.equal(stop({ entries: [...OPENED_PR, raised] }), null)
  assert.ok(stop({ entries: [...OPENED_PR, raised], gh: { ...OPEN_PR, headRefOid: 'e5f6a7b8' } }))
})

test('a second create that prints the same url does not hide who opened it', () => {
  const again = [createCall('gh pr create', { id: 'again', timestamp: ago(DAY_MS / 2) }), output(`already exists: ${PR}`, 'again')]
  assert.ok(stop({ entries: [...OPENED_PR, ...again] }))
})

test('a create call is recognized with flags before it, as new, and through the api', () => {
  for (const command of ['gh -R microlinkhq/www pr create', 'gh pr new --fill', 'gh \\\n  pr create --fill', 'gh api repos/microlinkhq/www/pulls -X POST']) {
    assert.ok(stop({ entries: [createCall(command), output(PR)] }), command)
  }
})

test('a forge clock slightly behind ours still counts as created by the call', () => {
  assert.ok(stop({ gh: { ...OPEN_PR, createdAt: ago(DAY_MS + 30_000) } }))
})

test('a pull request opened after a reminder is still raised in the same continuation', () => {
  assert.ok(stop({ stop_hook_active: true }))
})

test('it stays out of the way offline, on odd input, or in an agent that does not list its background tasks', () => {
  assert.equal(stop({ background_tasks: [null], gh: null }), null)
  assert.equal(stop({ gh: null }), null)
  assert.equal(stop({ background_tasks: undefined }), null)
  assert.equal(stop({ transcript_path: '/nonexistent/session.jsonl' }), null)
})
