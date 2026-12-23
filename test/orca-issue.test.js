'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const BIN = path.join(__dirname, '..', 'bin', 'orca-issue')
const GATEWAY = 'https://github.com/microlinkhq/gateway/issues/669'
const API = 'https://gitlab.com/microlink/api/-/issues/404'

const FAKE = `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const name = path.basename(process.argv[1])
const args = process.argv.slice(2)
fs.appendFileSync(process.env.CALLS, JSON.stringify([name, ...args]) + '\\n')
const reply = value => console.log(JSON.stringify(value))
const override = JSON.parse(process.env.OVERRIDE || '{}')[name === 'orca' ? args[1] : name]
if (override) {
  process.stdout.write(override.stdout || '')
  process.stderr.write(override.stderr || '')
  if (override.signal) process.kill(process.pid, override.signal)
  process.exitCode = override.status || 0
  return
}
if (name !== 'orca') {
  const body = 'x'.repeat(Number(process.env.BODY_BYTES || 0))
  return reply({ title: process.env.TITLE || 'Pagó: the "slow" step', body, ...(name === 'gh' && { url: args[2] }) })
}
if (args[0] === 'repo') {
  return reply({ ok: true, result: { repos: [
    { id: 'none', path: '/none' },
    { id: 'gw', path: '/gateway', gitRemoteIdentity: { canonicalKey: 'github.com/microlinkhq/gateway' } },
    { id: 'api', path: '/api', gitRemoteIdentity: { canonicalKey: 'gitlab.com/microlink/api' } },
    { id: 'self', path: '/self', gitRemoteIdentity: { canonicalKey: 'git.acme.dev/group/sub/app' } },
    { id: 'dots', path: '/dotfiles', gitRemoteIdentity: { canonicalKey: 'github.com/Kikobeats/Dotfiles' } }
  ] } })
}
if (args[1] === 'create' && args.includes('id:' + process.env.FAIL_REPO)) {
  reply({ ok: false, error: { message: 'no space' } })
  process.exit(1)
}
const launch = { worktreeId: 'wt', outcome: { kind: 'terminal', handle: 'term' }, prompt: { outcome: 'handed-to-terminal' } }
reply({ ok: true, result: { worktree: { id: 'wt', path: '/workspaces/one' }, launch } })
`

const orcaIssue = (t, args, env = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-issue-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const name of ['orca', 'gh', 'glab']) fs.writeFileSync(path.join(dir, name), FAKE, { mode: 0o755 })
  const calls = path.join(dir, 'calls')
  fs.writeFileSync(calls, '')
  const result = spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    env: { PATH: dir, CALLS: calls, ...env }
  })
  const lines = fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean)
  return { ...result, calls: lines.map(line => JSON.parse(line)) }
}

const answering = (command, override, args = [GATEWAY]) => t =>
  orcaIssue(t, args, { OVERRIDE: JSON.stringify({ [command]: override }) })

const created = result => answering('create', { stdout: JSON.stringify({ ok: true, result }) })

const WORKTREE = { id: 'wt', path: '/workspaces/one' }
const delivered = outcome => ({ worktreeId: 'wt', prompt: { outcome } })

const createsOf = ({ calls }) => calls.filter(([, , action]) => action === 'create')
const valueOf = (call, flag) => call[call.indexOf(flag) + 1]

test('starts the agent in the repo of the issue, with no parent', t => {
  const result = orcaIssue(t, [GATEWAY, '--agent', 'claude', '--model', 'claude-opus-5-6', '--effort', 'high'])
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(createsOf(result), [[
    'orca', 'worktree', 'create', '--repo', 'id:gw', '--name', '669-pago-the-slow-step',
    '--reference', GATEWAY, '--no-parent', '--agent', 'claude', '--model', 'claude-opus-5-6',
    '--effort', 'high', '--prompt', `Address ${GATEWAY}`, '--json'
  ]])
  assert.equal(valueOf(result.calls.at(-1), '--display-name'), '#669 Pagó: the "slow" step')
})

test('uses claude and leaves its model alone by default', t => {
  const [create] = createsOf(orcaIssue(t, [GATEWAY]))
  assert.equal(valueOf(create, '--agent'), 'claude')
  assert.ok(!create.includes('--model') && !create.includes('--effort') && !create.includes('--activate'))
})

test('reads a GitLab issue with glab', t => {
  const result = orcaIssue(t, [API])
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.calls.some(([name, , target]) => name === 'glab' && target === 'projects/microlink%2Fapi/issues/404'))
  assert.equal(valueOf(createsOf(result)[0], '--repo'), 'id:api')
})

test('ignores the comment anchor, query and letter case of the URL', t => {
  const [create] = createsOf(orcaIssue(t, ['https://github.com/MicrolinkHQ/Gateway/issues/669?a=1#issuecomment-1']))
  assert.equal(valueOf(create, '--repo'), 'id:gw')
  assert.equal(valueOf(create, '--reference'), 'https://github.com/MicrolinkHQ/Gateway/issues/669')
})

test('adds the extra prompt after the URL', t => {
  const [create] = createsOf(orcaIssue(t, [GATEWAY, '--prompt', 'Only measure.', '--activate']))
  assert.equal(valueOf(create, '--prompt'), `Address ${GATEWAY}\n\nOnly measure.`)
  assert.ok(create.includes('--activate'))
})

test('names the workspace by number when the title has no latin letters', t => {
  const [create] = createsOf(orcaIssue(t, [GATEWAY], { TITLE: '修正' }))
  assert.equal(valueOf(create, '--name'), '669')
})

test('starts one agent per URL, once each', t => {
  assert.equal(createsOf(orcaIssue(t, [GATEWAY, API, GATEWAY])).length, 2)
})

test('one failed start does not stop the others', t => {
  const result = orcaIssue(t, [GATEWAY, API], { FAIL_REPO: 'gw' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /issues\/669: orca worktree create failed: no space/)
  assert.equal(createsOf(result).length, 2)
})

test('a dry run starts nothing', t => {
  const result = orcaIssue(t, [GATEWAY, '--dry-run'])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /#669 .*\n {2}\/gateway -> 669-pago-the-slow-step \(claude\)/)
  assert.ok(result.calls.every(([, , action]) => action !== 'create' && action !== 'set'))
})

for (const [name, args, message] of [
  ['no URL', [], /missing an issue URL/],
  ['a pull request URL', ['https://github.com/microlinkhq/gateway/pull/1'], /not an issue URL/],
  ['a merge request URL', ['https://gitlab.com/microlink/api/-/merge_requests/1'], /not an issue URL/],
  ['a word that is not a URL', ['669'], /not an issue URL: 669/],
  ['a plain http URL', [GATEWAY.replace('https', 'http')], /not an issue URL/],
  ['a GitLab URL without the /-/ Orca needs', ['https://gitlab.com/microlink/api/issues/404'], /not an issue URL/],
  ['a GitHub Enterprise URL', ['https://ghe.acme.dev/a/b/issues/1'], /not an issue URL/],
  ['a GitHub URL with a GitLab path', ['https://github.com/a/b/-/issues/1'], /not an issue URL/],
  ['a URL with text after the number', [`${GATEWAY}/events`], /not an issue URL/],
  ['a repo Orca does not have', [GATEWAY, 'https://github.com/a/b/issues/1'], /github\.com\/a\/b is not in Orca/],
  ['an effort without a model', [GATEWAY, '--effort', 'high'], /--effort needs --model/],
  ['an unknown option', [GATEWAY, '--nope'], /Unknown option/]
]) {
  test(`refuses ${name} before starting anything`, t => {
    const result = orcaIssue(t, args)
    assert.equal(result.status, 1)
    assert.match(result.stderr, message)
    assert.equal(createsOf(result).length, 0)
  })
}

for (const [name, url, apiPath] of [
  ['a work item', 'https://gitlab.com/microlink/api/-/work_items/404', 'projects/microlink%2Fapi/issues/404'],
  ['an incident', 'https://gitlab.com/microlink/api/-/issues/incident/404/', 'projects/microlink%2Fapi/issues/404'],
  ['a self-managed subgroup', 'https://git.acme.dev/group/sub/app/-/issues/7', 'projects/group%2Fsub%2Fapp/issues/7']
]) {
  test(`reads ${name} from its GitLab host`, t => {
    const result = orcaIssue(t, [url])
    assert.equal(result.status, 0, result.stderr)
    const [glab] = result.calls.filter(([command]) => command === 'glab')
    assert.deepEqual(glab, ['glab', 'api', apiPath, '--hostname', new URL(url).host])
    assert.equal(valueOf(createsOf(result)[0], '--reference'), url.replace(/\/$/, ''))
  })
}

const found = (command, issue, args) => answering(command, { stdout: JSON.stringify(issue) }, args)

test('asks gh for the issue and orca for its repos, both as JSON', t => {
  const { calls } = orcaIssue(t, [GATEWAY])
  assert.deepEqual(calls.slice(0, 2), [
    ['orca', 'repo', 'list', '--json'],
    ['gh', 'issue', 'view', GATEWAY, '--json', 'title,url']
  ])
  assert.deepEqual(calls.at(-1), ['orca', 'worktree', 'set', '--worktree', 'id:wt', '--display-name', '#669 Pagó: the "slow" step', '--json'])
})

test('starts one agent for two spellings of an issue', t => {
  const result = orcaIssue(t, [GATEWAY, `${GATEWAY}/`, `${GATEWAY}#issuecomment-1`, GATEWAY.replace('microlinkhq', 'MicrolinkHQ')])
  assert.equal(createsOf(result).length, 1)
})

test('cuts a long title without leaving a hyphen at either end', t => {
  const [create] = createsOf(orcaIssue(t, [GATEWAY], { TITLE: `[${'a'.repeat(38)} tail]` }))
  assert.equal(valueOf(create, '--name'), `669-${'a'.repeat(38)}`)
})

test('runs the orca CLI that ORCA_CLI_COMMAND names', t => {
  const result = orcaIssue(t, [GATEWAY], { ORCA_CLI_COMMAND: 'orca-dev' })
  assert.match(result.stderr, /^orca-issue: orca-dev is not installed/)
})

test('reports a CLI that cannot be run', t => {
  const result = orcaIssue(t, [GATEWAY], { ORCA_CLI_COMMAND: os.tmpdir() })
  assert.match(result.stderr, /EACCES/)
  assert.equal(result.status, 1)
})

for (const [name, override, reason] of [
  ['the message of a JSON error', { stdout: '{"ok":false,"error":{"message":"runtime down"}}', stderr: 'noise' }, /failed: runtime down\n/],
  ['stderr when there is no JSON', { stderr: 'no auth\n', status: 1 }, /failed: no auth\n/],
  ['stdout when stderr is empty', { stdout: 'plain words', status: 1 }, /failed: plain words\n/],
  ['the exit code of a silent failure', { status: 3 }, /failed: exit code 3\n/],
  ['the signal that killed it', { signal: 'SIGKILL' }, /failed: SIGKILL\n/],
  ['a failing exit with a JSON body', { stdout: '{"ok":true}', status: 1 }, /failed: \{"ok":true\}/],
  ['output that is not JSON', { stdout: 'oops' }, /failed: oops\n/]
]) {
  test(`reports ${name}`, t => {
    const result = answering('gh', override)(t)
    assert.equal(result.status, 1)
    assert.match(result.stderr, reason)
    assert.equal(createsOf(result).length, 0)
  })
}

for (const outcome of ['journaled', 'handed-to-terminal']) {
  test(`succeeds when the prompt was ${outcome}`, t => {
    const result = created({ worktree: WORKTREE, launch: delivered(outcome) })(t)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stderr, '')
  })
}

for (const [outcome, launch] of [
  ['not-delivered', delivered('not-delivered')],
  ['unconfirmed', delivered('unconfirmed')],
  ['not reported', { worktreeId: 'wt' }],
  ['not reported', undefined]
]) {
  test(`fails, and still names the workspace, when the prompt was ${outcome}`, t => {
    const result = created({ worktree: WORKTREE, launch })(t)
    assert.equal(result.status, 1)
    assert.match(result.stderr, new RegExp(`prompt was ${outcome}: check /workspaces/one before`))
    assert.equal(result.calls.at(-1)[2], 'set')
  })
}

test('succeeds on an agent that started even if Orca could not show its workspace', t => {
  const result = created({ launch: { worktreeId: 'repo::/path', prompt: { outcome: 'journaled' } } })(t)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /\n {2}repo::\/path\n/)
  assert.equal(valueOf(result.calls.at(-1), '--worktree'), 'id:repo::/path')
})

test('names the workspace of an older Orca reply that has no launch', t => {
  const result = created({ worktree: WORKTREE })(t)
  assert.equal(valueOf(result.calls.at(-1), '--worktree'), 'id:wt')
})

for (const [name, result] of [
  ['the launch', { worktree: WORKTREE, launch: { ...delivered('journaled'), warning: 'setup skipped' } }],
  ['the reply itself', { worktree: WORKTREE, launch: delivered('journaled'), warning: 'setup skipped' }]
]) {
  test(`passes on a warning from ${name}`, t => {
    const run = created(result)(t)
    assert.equal(run.status, 0)
    assert.match(run.stderr, /issues\/669: warning: setup skipped/)
  })
}

test('passes on what orca writes to stderr when it succeeds', t => {
  const stdout = JSON.stringify({ ok: true, result: { worktree: WORKTREE, launch: delivered('journaled') } })
  const result = answering('create', { stdout, stderr: 'warning: setup did not run\n' })(t)
  assert.equal(result.stderr, 'warning: setup did not run\n')
})

test('reports a display name that could not be set, after printing the workspace', t => {
  const result = answering('set', { stderr: 'gone', status: 1 })(t)
  assert.equal(result.status, 1)
  assert.match(result.stdout, /\/workspaces\/one/)
  assert.match(result.stderr, /orca worktree set failed: gone/)
})

for (const flag of ['--help', '-h']) {
  test(`${flag} prints the usage and calls nothing`, t => {
    const result = orcaIssue(t, [flag])
    assert.equal(result.status, 0)
    assert.match(result.stdout, /^Usage: orca-issue/)
    assert.deepEqual(result.calls, [])
  })
}

test('-n is a dry run that names the model and effort', t => {
  const result = orcaIssue(t, [GATEWAY, '-n', '--model', 'm', '--effort', 'high'])
  assert.match(result.stdout, /\(claude, m, high\)/)
  assert.equal(createsOf(result).length, 0)
})

test('refuses a pull request number written as an issue URL', t => {
  const url = 'https://github.com/microlinkhq/gateway/pull/669'
  const result = found('gh', { title: 'a change', url })(t)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /not an issue URL: https:.*\/pull\/669/)
  assert.equal(createsOf(result).length, 0)
})

test('follows a transferred GitHub issue to the repo it is in now', t => {
  const url = 'https://github.com/microlinkhq/gateway/issues/12'
  const result = found('gh', { title: 'moved', url }, ['https://github.com/a/b/issues/1'])(t)
  assert.equal(result.status, 0, result.stderr)
  const [create] = createsOf(result)
  assert.equal(valueOf(create, '--repo'), 'id:gw')
  assert.equal(valueOf(create, '--reference'), url)
  assert.equal(valueOf(create, '--name'), '12-moved')
})

test('refuses a moved GitLab issue', t => {
  const result = found('glab', { title: 'old', moved_to_id: 9 }, [API])(t)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /issues\/404 was moved to another project/)
  assert.equal(createsOf(result).length, 0)
})

test('starts one agent for each of two issues in the same repo', t => {
  const result = orcaIssue(t, [GATEWAY, GATEWAY.replace('669', '670')])
  assert.equal(createsOf(result).length, 2)
})

test('finds a repo whose remote is written with capitals', t => {
  const [create] = createsOf(orcaIssue(t, ['https://github.com/kikobeats/dotfiles/issues/1']))
  assert.equal(valueOf(create, '--repo'), 'id:dots')
})

test('drops accents without splitting the word', t => {
  const [create] = createsOf(orcaIssue(t, [GATEWAY], { TITLE: 'Añadir métricas' }))
  assert.equal(valueOf(create, '--name'), '669-anadir-metricas')
})

test('reads a reply larger than the default output buffer', t => {
  const result = orcaIssue(t, [GATEWAY], { BODY_BYTES: String(2 * 1024 * 1024) })
  assert.equal(result.status, 0, result.stderr)
})

test('reads a number with leading zeros as the same issue', t => {
  const result = orcaIssue(t, [API, API.replace('404', '0404')])
  const creates = createsOf(result)
  assert.equal(creates.length, 1)
  assert.equal(valueOf(creates[0], '--name'), '404-pago-the-slow-step')
})

test('does not contact a GitLab host whose repo is not in Orca', t => {
  const result = orcaIssue(t, ['https://evil.example/a/b/-/issues/1'])
  assert.match(result.stderr, /evil\.example\/a\/b is not in Orca/)
  assert.ok(result.calls.every(([command]) => command !== 'glab'))
})

test('records the tab that ran it as the parent of the new agent tab', t => {
  const config = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-issue-config-'))
  t.after(() => fs.rmSync(config, { recursive: true, force: true }))
  const launch = { ...delivered('handed-to-terminal'), outcome: { kind: 'terminal', handle: 'term_child' } }
  const OVERRIDE = JSON.stringify({ create: { stdout: JSON.stringify({ ok: true, result: { worktree: WORKTREE, launch } }) } })
  const result = orcaIssue(t, [GATEWAY], { OVERRIDE, CLAUDE_CONFIG_DIR: config, ORCA_TERMINAL_HANDLE: 'term_parent' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(fs.readFileSync(path.join(config, 'tabs', 'term_child'), 'utf8'), 'term_parent')
})
