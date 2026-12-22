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
if (name !== 'orca') return reply({ title: process.env.TITLE || 'Pagó: the "slow" step' })
if (args[0] === 'repo') {
  return reply({ ok: true, result: { repos: [
    { id: 'none', path: '/none' },
    { id: 'gw', path: '/gateway', gitRemoteIdentity: { canonicalKey: 'github.com/microlinkhq/gateway' } },
    { id: 'api', path: '/api', gitRemoteIdentity: { canonicalKey: 'gitlab.com/microlink/api' } }
  ] } })
}
if (args[1] === 'create' && args.includes('id:' + process.env.FAIL_REPO)) {
  reply({ ok: false, error: { message: 'no space' } })
  process.exit(1)
}
reply({ ok: true, result: { worktree: { id: 'wt', path: '/workspaces/one' } } })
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
