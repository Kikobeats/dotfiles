import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { removeMergedBranches } from './branches.mjs'
import { linesOf } from './finish.mjs'

const git = (args, cwd) => {
  const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' })
  return ran.status === 0 ? ran.stdout.trim() : null
}

const must = (args, cwd) => {
  const out = git(args, cwd)
  assert.notEqual(out, null, args.join(' '))
  return out
}

const repository = t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-branches-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const origin = join(dir, 'acme', 'app.git')
  const main = join(dir, 'app')
  mkdirSync(origin, { recursive: true })
  must(['init', '-q', '--bare', '-b', 'master'], origin)
  must(['clone', '-q', origin, main], dir)
  must(['remote', 'set-url', 'origin', 'git@github.com:acme/app.git'], main)
  const ssh = join(dir, 'ssh')
  writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${dir}' && eval "$last"\n`, { mode: 0o755 })
  process.env.GIT_SSH_COMMAND = ssh
  process.env.GIT_SSH_VARIANT = 'simple'
  must(['commit', '-q', '--allow-empty', '-m', 'first'], main)
  must(['push', '-q', 'origin', 'HEAD:master'], main)
  must(['remote', 'set-head', 'origin', 'master'], main)
  must(['switch', '-q', '-c', 'fix'], main)
  must(['commit', '-q', '--allow-empty', '-m', 'fix'], main)
  must(['push', '-q', 'origin', 'fix'], main)
  const head = must(['rev-parse', 'HEAD'], main)
  must(['switch', '-q', 'master'], main)
  return { dir, origin, main, head }
}

const listing = ({ main, open = {}, over = () => undefined }) => async (command, args) => {
  const answer = over(command, args)
  if (answer !== undefined) return answer
  if (command === 'git') return linesOf(command, args, { cwd: main, timeoutMs: 10_000 })
  return [JSON.stringify(open[args.find(arg => ['--head', '--base', '--source-branch', '--target-branch'].includes(arg))] ?? [])]
}

const clean = (made, { pr, open, over, ...spec } = {}) =>
  removeMergedBranches({
    main: made.main,
    forge: 'github',
    repo: 'github.com/acme/app',
    number: '7',
    pr: { open: false, merged: true, branch: 'fix', head: made.head, ...pr },
    git,
    list: listing({ main: made.main, open, over }),
    ...spec
  })

const local = made => git(['rev-parse', '-q', '--verify', 'refs/heads/fix'], made.main)
const remote = made => git(['rev-parse', '-q', '--verify', 'refs/heads/fix'], made.origin)

test('a merged pull request loses its local and its remote branch', async t => {
  const made = repository(t)
  assert.deepEqual(await clean(made), { settled: true, message: 'deleted the local branch, deleted the remote branch' })
  assert.equal(local(made), null)
  assert.equal(remote(made), null)
})

test('a second cleanup finds nothing left', async t => {
  const made = repository(t)
  await clean(made)
  assert.deepEqual(await clean(made), { settled: true, message: 'no local branch, no remote branch' })
})

test('a pull request closed without merging keeps both branches', async t => {
  const made = repository(t)
  await clean(made, { pr: { merged: false } })
  assert.equal(local(made), made.head)
  assert.equal(remote(made), made.head)
})

test('a fork has no branch here to delete', async t => {
  const made = repository(t)
  assert.equal((await clean(made, { pr: { branch: null } })).message, 'the branch belongs to a fork')
  assert.equal(remote(made), made.head)
})

test('the default branch is never deleted', async t => {
  const made = repository(t)
  const master = must(['rev-parse', 'master'], made.origin)
  await clean(made, { pr: { branch: 'master', head: master } })
  assert.equal(must(['rev-parse', 'master'], made.origin), master)
})

test('commits that are not in the pull request keep the local branch', async t => {
  const made = repository(t)
  must(['switch', '-q', 'fix'], made.main)
  must(['commit', '-q', '--allow-empty', '-m', 'unpushed'], made.main)
  must(['switch', '-q', 'master'], made.main)
  const tip = local(made)
  assert.match((await clean(made)).message, /^kept the local branch: it has commits/)
  assert.equal(local(made), tip)
})

test('a checked out branch is kept and the remote one still goes', async t => {
  const made = repository(t)
  must(['switch', '-q', 'fix'], made.main)
  assert.equal((await clean(made)).message, 'kept the local branch: it is checked out, deleted the remote branch')
  assert.equal(local(made), made.head)
  assert.equal(remote(made), null)
})

test('a remote branch that moved after the merge stays', async t => {
  const made = repository(t)
  const later = must(['commit-tree', `${made.head}^{tree}`, '-p', made.head, '-m', 'later'], made.origin)
  must(['update-ref', 'refs/heads/fix', later], made.origin)
  assert.match((await clean(made)).message, /it moved after the merge$/)
  assert.equal(remote(made), later)
})

test('a push that lands just before the delete is not lost', async t => {
  const made = repository(t)
  const later = must(['commit-tree', `${made.head}^{tree}`, '-p', made.head, '-m', 'raced'], made.origin)
  const over = command => {
    if (command === 'gh') must(['update-ref', 'refs/heads/fix', later], made.origin)
  }
  assert.equal((await clean(made, { over })).settled, false)
  assert.equal(remote(made), later)
})

for (const flag of ['--head', '--base']) {
  test(`a remote branch an open pull request uses as ${flag} stays`, async t => {
    const made = repository(t)
    assert.match((await clean(made, { open: { [flag]: [{ number: 9 }] } })).message, /an open pull request uses it$/)
    assert.equal(remote(made), made.head)
  })
}

test('a gitlab branch is deleted after both merge request listings', async t => {
  const made = repository(t)
  const asked = []
  const over = (command, args) => {
    if (command === 'glab') asked.push(`${args[3]} ${args[4]}`)
  }
  await clean(made, { forge: 'gitlab', over })
  assert.deepEqual(asked, ['acme/app --source-branch', 'acme/app --target-branch'])
  assert.equal(remote(made), null)
})

for (const [what, over] of [
  ['the open pull requests', command => (command === 'gh' ? null : undefined)],
  ['the remote branch', (command, args) => (args[0] === 'ls-remote' ? null : undefined)],
  ['the delete', (command, args) => (args[0] === 'push' ? null : undefined)]
]) {
  test(`a failure of ${what} keeps the branch and is tried again`, async t => {
    const made = repository(t)
    assert.equal((await clean(made, { over })).settled, false)
    assert.equal(remote(made), made.head)
  })
}

test('an origin that is another repository is left alone', async t => {
  const made = repository(t)
  assert.match((await clean(made, { repo: 'github.com/other/app' })).message, /origin is another repository$/)
  assert.equal(remote(made), made.head)
})
