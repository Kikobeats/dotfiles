import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { mergedBranchRemoval } from './branches.mjs'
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

const roleOf = (command, args) => {
  if (command === 'gh') return args[0] === 'api' ? 'head' : 'base'
  if (args.includes('--target-branch')) return 'base'
  return args[args.indexOf('-R') + 1] === 'https://gitlab.com/acme/app' ? 'head' : 'upstream'
}

const listing = ({ main, open = {}, parent, over = () => undefined }) => async (command, args) => {
  const answer = over(command, args)
  if (answer !== undefined) return answer
  if (command === 'git') return linesOf(command, args, { cwd: main, timeoutMs: 10_000 })
  if (command === 'glab' && args[0] === 'api') return [JSON.stringify(parent ? { forked_from_project: { path_with_namespace: parent } } : {})]
  return [String(open[roleOf(command, args)] ?? 0)]
}

const removal = (made, { open, parent, over, ...spec } = {}) => {
  const remover = mergedBranchRemoval({
    main: made.main,
    forge: 'github',
    repo: 'github.com/acme/app',
    number: '7',
    git,
    owns: () => true,
    record: () => {},
    list: listing({ main: made.main, open, parent, over }),
    ...spec
  })
  return pr => remover({ open: false, merged: true, branch: 'fix', head: made.head, ...pr })
}

const clean = (made, { pr, ...spec } = {}) => removal(made, spec)(pr)

const DELETED = /^Deleted branch fix \(was [0-9a-f]+\), deleted the remote branch$/

const local = made => git(['rev-parse', '-q', '--verify', 'refs/heads/fix'], made.main)
const remote = made => git(['rev-parse', '-q', '--verify', 'refs/heads/fix'], made.origin)

test('a merged pull request loses its local and its remote branch', async t => {
  const made = repository(t)
  assert.deepEqual(await clean(made), { settled: true, message: `Deleted branch fix (was ${must(['rev-parse', '--short', made.head], made.main)}), deleted the remote branch` })
  assert.equal(local(made), null)
  assert.equal(remote(made), null)
})

test('a second cleanup finds nothing left', async t => {
  const made = repository(t)
  await clean(made)
  assert.deepEqual(await clean(made), { settled: true, message: 'no local branch, no remote branch' })
})

test('a branch brought back while another step is retried is not deleted again', async t => {
  const made = repository(t)
  const remove = removal(made)
  const first = await remove()
  must(['branch', 'fix', made.head], made.main)
  must(['push', '-q', 'origin', 'fix'], made.main)
  assert.deepEqual(await remove(), first)
  assert.equal(local(made), made.head)
  assert.equal(remote(made), made.head)
})

test('a branch that was already absent is not deleted when it appears on a later pass', async t => {
  const made = repository(t)
  must(['branch', '-D', 'fix'], made.main)
  must(['update-ref', '-d', 'refs/heads/fix'], made.origin)
  const remove = removal(made)
  await remove()
  must(['branch', 'fix', made.head], made.main)
  must(['push', '-q', 'origin', 'fix'], made.main)
  assert.equal((await remove()).message, 'no local branch, no remote branch')
  assert.equal(local(made), made.head)
  assert.equal(remote(made), made.head)
})

test('a local branch a worktree let go of is deleted on a later pass', async t => {
  const made = repository(t)
  const remove = removal(made)
  const tree = join(made.dir, 'other')
  must(['worktree', 'add', '-q', tree, 'fix'], made.main)
  assert.equal((await remove()).message, 'kept the local branch: a worktree is using it, deleted the remote branch')
  must(['worktree', 'remove', tree], made.main)
  assert.match((await remove()).message, DELETED)
  assert.equal(local(made), null)
})

test('only the side that did not delete is tried again', async t => {
  const made = repository(t)
  let failing = true
  const remove = removal(made, { over: (command, args) => (failing && args[0] === 'push' ? null : undefined) })
  assert.equal((await remove()).settled, false)
  failing = false
  assert.match((await remove()).message, DELETED)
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
  assert.deepEqual(await clean(made), { settled: true, message: 'kept the local branch: a worktree is using it, deleted the remote branch' })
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

for (const [forge, role, spec] of [
  ['github', 'head', {}],
  ['github', 'base', {}],
  ['gitlab', 'head', {}],
  ['gitlab', 'base', {}],
  ['gitlab', 'upstream', { parent: 'upstream/app' }]
]) {
  test(`a remote branch with an open ${role} pull request stays on ${forge}`, async t => {
    const made = repository(t)
    assert.match((await clean(made, { forge, open: { [role]: 1 }, ...spec })).message, /an open pull request uses it$/)
    assert.equal(remote(made), made.head)
  })
}

const recording = (asked, command) => (ran, args) => {
  if (ran === command) asked.push(args)
}

test('github is asked for the pull requests of this branch, upstream ones included', async t => {
  const made = repository(t)
  const asked = []
  await clean(made, { over: recording(asked, 'gh') })
  const [fromBranch, ontoBranch] = asked
  assert.match(fromBranch[5], /associatedPullRequests\(states:OPEN\)\{totalCount\}/)
  assert.deepEqual(fromBranch.slice(0, 4), ['api', '--hostname', 'github.com', 'graphql'])
  assert.deepEqual(fromBranch.slice(6), ['-f', 'owner=acme', '-f', 'name=app', '-f', 'ref=refs/heads/fix', '--jq', '.data.repository.ref.associatedPullRequests.totalCount'])
  assert.deepEqual(ontoBranch, ['pr', 'list', '--repo', 'github.com/acme/app', '--base', 'fix', '--state', 'open', '--json', 'number', '--jq', 'length'])
})

test('a gitlab fork also asks the project it was forked from', async t => {
  const made = repository(t)
  const asked = []
  await clean(made, { forge: 'gitlab', parent: 'upstream/app', over: recording(asked, 'glab') })
  assert.deepEqual(asked.map(args => args.slice(0, 5).join(' ')), [
    'api --hostname gitlab.com projects/acme%2Fapp',
    'mr list -R https://gitlab.com/acme/app --source-branch',
    'mr list -R https://gitlab.com/acme/app --target-branch',
    'mr list -R https://gitlab.com/upstream/app --source-branch'
  ])
  assert.equal(remote(made), null)
})

for (const [what, forge, over] of [
  ['the pull requests from the branch', 'github', (command, args) => (args[0] === 'api' ? null : undefined)],
  ['the pull requests onto the branch', 'github', (command, args) => (args[0] === 'pr' ? null : undefined)],
  ['a branch github no longer knows', 'github', (command, args) => (args[0] === 'api' ? ['null'] : undefined)],
  ['the gitlab project', 'gitlab', (command, args) => (args[0] === 'api' ? null : undefined)],
  ['the delete', 'github', (command, args) => (args[0] === 'push' ? null : undefined)]
]) {
  test(`a failure of ${what} keeps the remote branch and is tried again`, async t => {
    const made = repository(t)
    assert.equal((await clean(made, { forge, over })).settled, false)
    assert.equal(remote(made), made.head)
  })
}

test('an origin that cannot be read keeps both branches and is tried again', async t => {
  const made = repository(t)
  const over = (command, args) => (args[0] === 'ls-remote' ? null : undefined)
  assert.equal((await clean(made, { over })).settled, false)
  assert.equal(local(made), made.head)
  assert.equal(remote(made), made.head)
})

test('the default branch of origin is kept when the clone never recorded it', async t => {
  const made = repository(t)
  must(['remote', 'set-head', 'origin', '--delete'], made.main)
  const head = must(['rev-parse', 'master'], made.origin)
  assert.equal((await clean(made, { pr: { branch: 'master', head } })).message, 'kept master: it is the default branch')
  assert.equal(must(['rev-parse', 'master'], made.main), head)
  assert.equal(must(['rev-parse', 'master'], made.origin), head)
})

test('a branch whose name only ends like this one is not taken for it', async t => {
  const made = repository(t)
  must(['update-ref', 'refs/heads/a/refs/heads/fix', made.head], made.origin)
  must(['update-ref', '-d', 'refs/heads/fix'], made.origin)
  assert.match((await clean(made)).message, /no remote branch$/)
})

test('an origin that is another repository keeps its branch', async t => {
  const made = repository(t)
  assert.match((await clean(made, { repo: 'github.com/other/app' })).message, /origin is another repository$/)
  assert.equal(remote(made), made.head)
})

test('an origin that pushes to another repository keeps its branch', async t => {
  const made = repository(t)
  must(['remote', 'set-url', '--push', 'origin', 'git@github.com:someone/app.git'], made.main)
  assert.match((await clean(made)).message, /origin is another repository$/)
  assert.equal(remote(made), made.head)
})

test('an origin that fetches from another repository keeps its branch', async t => {
  const made = repository(t)
  must(['clone', '-q', '--bare', made.origin, join(made.dir, 'someone', 'app.git')], made.dir)
  must(['remote', 'set-url', 'origin', 'git@github.com:someone/app.git'], made.main)
  must(['remote', 'set-url', '--push', 'origin', 'git@github.com:acme/app.git'], made.main)
  assert.match((await clean(made)).message, /origin is another repository$/)
  assert.equal(remote(made), made.head)
})

test('the URLs of origin that cannot be read keep the remote branch and are tried again', async t => {
  const made = repository(t)
  const failing = (args, cwd) => (args[1] === 'get-url' ? null : git(args, cwd))
  assert.equal((await clean(made, { git: failing })).settled, false)
  assert.equal(remote(made), made.head)
})

test('a branch under this name is not taken for it', async t => {
  const made = repository(t)
  must(['branch', '-D', 'fix'], made.main)
  must(['branch', 'fix/more', made.head], made.main)
  assert.match((await clean(made)).message, /^no local branch/)
  assert.equal(must(['rev-parse', 'fix/more'], made.main), made.head)
})

test('a deleted local branch leaves no configuration behind', async t => {
  const made = repository(t)
  must(['config', 'branch.fix.remote', 'origin'], made.main)
  await clean(made)
  assert.equal(git(['config', 'branch.fix.remote'], made.main), null)
})

const held = {
  bisecting: tree => must(['bisect', 'start'], tree),
  rebasing: tree => assert.equal(git(['rebase', '-q', '--exec', 'false', 'HEAD~1'], tree), null)
}

for (const [doing, start] of Object.entries(held)) {
  test(`a local branch a worktree is ${doing} is kept`, async t => {
    const made = repository(t)
    const tree = join(made.dir, 'other')
    must(['worktree', 'add', '-q', tree, 'fix'], made.main)
    start(tree)
    if (doing === 'bisecting') must(['checkout', '-q', '--detach'], tree)
    assert.ok(!must(['worktree', 'list', '--porcelain'], made.main).includes('branch refs/heads/fix'))
    const outcome = await clean(made)
    assert.equal(outcome.settled, false)
    assert.match(outcome.message, /^kept the local branch: a rebase or bisect is using it/)
    assert.equal(local(made), made.head)
  })
}

test('git itself refuses a local branch checked out just before the delete', async t => {
  const made = repository(t)
  const taking = (args, cwd) => {
    if (args[0] === 'branch') must(['worktree', 'add', '-q', join(made.dir, 'other'), 'fix'], made.main)
    return git(args, cwd)
  }
  assert.match((await clean(made, { git: taking })).message, /^kept the local branch: a worktree is using it/)
  assert.equal(local(made), made.head)
})

const commitOnto = (made, branch) => {
  const later = must(['commit-tree', `${made.head}^{tree}`, '-p', made.head, '-m', 'later'], made.main)
  must(['update-ref', `refs/heads/${branch}`, later], made.main)
  return later
}

const movingBefore = (made, command) => (args, cwd) => {
  if (args[0] === command) made.later = commitOnto(made, 'fix')
  return git(args, cwd)
}

test('a local branch that moves while the merged commit is fetched is kept', async t => {
  const made = repository(t)
  assert.match((await clean(made, { git: movingBefore(made, 'cat-file') })).message, /^kept the local branch: it has commits/)
  assert.equal(local(made), made.later)
})

test('the log names the tip git deleted, even one that moved after the comparison', async t => {
  const made = repository(t)
  const { message } = await clean(made, { git: movingBefore(made, 'branch') })
  assert.ok(message.startsWith(`Deleted branch fix (was ${must(['rev-parse', '--short', made.later], made.main)})`), message)
})

test('the deleted tip is recorded at once, even when the claim is lost before the remote branch', async t => {
  const made = repository(t)
  const recorded = []
  const held = [true, false]
  const outcome = await clean(made, { owns: () => held.shift(), record: line => recorded.push(line) })
  assert.equal(outcome.settled, false)
  assert.deepEqual(recorded, [`Deleted branch fix (was ${must(['rev-parse', '--short', made.head], made.main)})`])
  assert.equal(remote(made), made.head)
})

test('a tip that cannot be logged stays in the outcome, on later passes too', async t => {
  const made = repository(t)
  const record = () => {
    throw new Error('disk full')
  }
  const remove = removal(made, { record })
  const first = await remove()
  assert.match(first.message, /^Deleted branch fix \(was [0-9a-f]+\) \(not logged: disk full\), /)
  assert.deepEqual(await remove(), first)
})

test('a branch that is a symbolic ref loses the link and keeps its target', async t => {
  const made = repository(t)
  must(['branch', 'target', made.head], made.main)
  must(['symbolic-ref', 'refs/heads/fix', 'refs/heads/target'], made.main)
  await clean(made)
  assert.equal(local(made), null)
  assert.equal(must(['rev-parse', 'target'], made.main), made.head)
})

test('a tag named like the branch does not move it', async t => {
  const made = repository(t)
  must(['tag', 'fix', 'master'], made.main)
  assert.match((await clean(made)).message, /^Deleted branch fix/)
  assert.equal(local(made), null)
})

for (const [what, commands, message] of [
  ['the merged commit', ['cat-file'], /merged commit could not be fetched/],
  ['the branch itself', ['for-each-ref'], /it could not be read/],
  ['the comparison', ['rev-list'], /could not be compared/],
  ['the worktrees before the delete', ['worktree'], /the worktrees could not be listed/],
  ['the git directory', ['rev-parse'], /the repository could not be read/],
  ['the repository settings', ['config'], /the repository could not be read/]
]) {
  test(`a local branch stays when ${what} cannot be read`, async t => {
    const made = repository(t)
    const failing = (args, cwd) => (commands.includes(args[0]) ? null : git(args, cwd))
    const outcome = await clean(made, { git: failing })
    assert.equal(outcome.settled, false)
    assert.match(outcome.message, message)
    assert.equal(local(made), made.head)
  })
}

test('a local branch stays when the worktrees after git refused the delete cannot be read', async t => {
  const made = repository(t)
  let refused = false
  const failing = (args, cwd) => {
    if (args[0] === 'branch') refused = true
    return refused && ['branch', 'worktree'].includes(args[0]) ? null : git(args, cwd)
  }
  const outcome = await clean(made, { git: failing })
  assert.equal(outcome.settled, false)
  assert.match(outcome.message, /git would not delete it/)
  assert.equal(local(made), made.head)
})

test('a remote branch kept for an open pull request is not reconsidered', async t => {
  const made = repository(t)
  const open = { head: 1 }
  const remove = removal(made, { open })
  await remove()
  open.head = 0
  assert.match((await remove()).message, /an open pull request uses it$/)
  assert.equal(remote(made), made.head)
})

test('a review that no longer holds the pull request deletes neither branch', async t => {
  const made = repository(t)
  const outcome = await clean(made, { owns: () => false })
  assert.equal(outcome.settled, false)
  assert.equal(outcome.message, 'kept the local branch: this review no longer holds the pull request, kept the remote branch: this review no longer holds the pull request')
  assert.equal(local(made), made.head)
  assert.equal(remote(made), made.head)
})

const FOLDED = 'refs/heads/owner/fix'
const PR_BRANCH = 'Owner/fix'

const underAnotherCase = made => {
  must(['branch', 'owner/first', 'master'], made.main)
  must(['branch', PR_BRANCH, made.head], made.main)
  must(['config', `branch.${PR_BRANCH}.remote`, 'origin'], made.main)
}

const localRefs = made => must(['for-each-ref', '--format=%(refname)', 'refs/heads'], made.main).toLowerCase().split('\n')

const onlyWhereCaseIsIgnored = t => {
  const made = repository(t)
  if (git(['config', '--type=bool', 'core.ignorecase'], made.main) === 'true') return made
  t.skip('the filesystem tells the two names apart')
  return null
}

test('a branch stored under a folder of another case is deleted', async t => {
  const made = repository(t)
  underAnotherCase(made)
  const { message } = await clean(made, { pr: { branch: PR_BRANCH } })
  assert.match(message, /^Deleted branch owner\/fix \(was [0-9a-f]+\), no remote branch$/i)
  assert.ok(!localRefs(made).includes(FOLDED))
  assert.equal(git(['config', `branch.${PR_BRANCH}.remote`], made.main), null)
})

test('a branch checked out under another case is kept', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  underAnotherCase(made)
  must(['worktree', 'add', '-q', join(made.dir, 'other'), 'owner/fix'], made.main)
  const { message } = await clean(made, { pr: { branch: PR_BRANCH } })
  assert.equal(message, 'kept the local branch: a worktree is using it, no remote branch')
  assert.ok(localRefs(made).includes(FOLDED))
})

const packed = made => must(['pack-refs', '--all'], made.main)

test('a packed branch stored under another case is deleted with its settings', async t => {
  const made = repository(t)
  underAnotherCase(made)
  packed(made)
  const { message, settled } = await clean(made, { pr: { branch: PR_BRANCH } })
  assert.equal(settled, true)
  assert.match(message, /^Deleted branch owner\/fix \(was [0-9a-f]+\), no remote branch$/i)
  assert.ok(!localRefs(made).includes(FOLDED))
  assert.equal(git(['config', `branch.${PR_BRANCH}.remote`], made.main), null)
})

test('the branch spelled as the pull request spells it wins over another spelling', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  must(['branch', PR_BRANCH, 'master'], made.main)
  packed(made)
  must(['update-ref', FOLDED, made.head], made.main)
  packed(made)
  await clean(made, { pr: { branch: 'owner/fix' } })
  assert.equal(must(['for-each-ref', '--format=%(refname)', '--ignore-case', FOLDED], made.main), `refs/heads/${PR_BRANCH}`)
})

const STOP_AT_FIRST_COMMIT = ['-c', 'sequence.editor=sed -i.bak "1s/^pick/edit/"', 'rebase', '-q', '-i']

const operations = {
  'a rebase': other => must([...STOP_AT_FIRST_COMMIT, 'HEAD~1'], other),
  'a rebase with the apply backend': other => {
    must(['switch', '-q', '-c', 'base', 'master'], other)
    writeFileSync(join(other, 'clash'), 'base')
    must(['add', 'clash'], other)
    must(['commit', '-q', '-m', 'base'], other)
    must(['switch', '-q', 'owner/fix'], other)
    writeFileSync(join(other, 'clash'), 'fix')
    must(['add', 'clash'], other)
    must(['commit', '-q', '-m', 'clash'], other)
    assert.equal(git(['rebase', '-q', '--apply', 'base'], other), null)
  },
  'a bisect': other => {
    must(['commit', '-q', '--allow-empty', '-m', 'second'], other)
    must(['commit', '-q', '--allow-empty', '-m', 'third'], other)
    must(['bisect', 'start', 'HEAD', 'HEAD~2'], other)
  },
  'a rebase that will move it': other => {
    must(['switch', '-q', '-c', 'above'], other)
    must(['commit', '-q', '--allow-empty', '-m', 'above'], other)
    must([...STOP_AT_FIRST_COMMIT, '--update-refs', 'master'], other)
  }
}

for (const [what, start] of Object.entries(operations)) {
  test(`a branch under another case is kept during ${what}`, async t => {
    const made = onlyWhereCaseIsIgnored(t)
    if (!made) return
    underAnotherCase(made)
    const other = join(made.dir, 'other')
    must(['worktree', 'add', '-q', other, 'owner/fix'], made.main)
    start(other)
    const head = must(['rev-parse', FOLDED], made.main)
    const { message } = await clean(made, { pr: { branch: PR_BRANCH, head } })
    assert.equal(message, 'kept the local branch: a rebase or bisect is using it, no remote branch')
    assert.ok(localRefs(made).includes(FOLDED))
  })
}

test('a branch of another case is another branch with reftable', async t => {
  const made = repository(t)
  must(['branch', 'owner/fix', made.head], made.main)
  if (git(['refs', 'migrate', '--ref-format=reftable'], made.main) === null) return t.skip('this git cannot migrate to reftable')
  const { message } = await clean(made, { pr: { branch: PR_BRANCH } })
  assert.equal(message, 'no local branch, no remote branch')
  assert.ok(localRefs(made).includes(FOLDED))
})

test('a branch of another case is another branch where git does not ignore case', async t => {
  const made = repository(t)
  must(['config', 'core.ignorecase', 'false'], made.main)
  must(['branch', 'owner/fix', made.head], made.main)
  const { message } = await clean(made, { pr: { branch: PR_BRANCH } })
  assert.equal(message, 'no local branch, no remote branch')
  assert.ok(localRefs(made).includes(FOLDED))
})

test('the local default branch is kept when the pull request spells it in another case', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  must(['switch', '-q', '--detach'], made.main)
  const { message, settled } = await clean(made, { pr: { branch: 'Master' } })
  assert.equal(message, 'kept the local branch: it is the default branch, no remote branch')
  assert.equal(settled, true)
  assert.ok(localRefs(made).includes('refs/heads/master'))
})

test('a file that is not a worktree under the worktrees folder is ignored', async t => {
  const made = repository(t)
  must(['worktree', 'add', '-q', '--detach', join(made.dir, 'other')], made.main)
  writeFileSync(join(made.main, '.git', 'worktrees', '.DS_Store'), '')
  assert.match((await clean(made)).message, DELETED)
})

test('a branch of another case is another branch with a reftable address', async t => {
  const made = repository(t)
  must(['branch', 'owner/fix', made.head], made.main)
  const addressed = (args, cwd) => (args.at(-1) === 'extensions.refstorage' ? 'reftable:///elsewhere' : git(args, cwd))
  const { message } = await clean(made, { pr: { branch: PR_BRANCH }, git: addressed })
  assert.equal(message, 'no local branch, no remote branch')
})

test('a branch of another case is another branch on a disk that tells names apart, whatever git recorded', async t => {
  const made = repository(t)
  must(['config', 'core.ignorecase', 'true'], made.main)
  must(['branch', 'owner/fix', made.head], made.main)
  const elsewhere = (args, cwd) => (args.includes('--git-common-dir') ? made.dir : git(args, cwd))
  const { message } = await clean(made, { pr: { branch: PR_BRANCH }, git: elsewhere })
  assert.equal(message, 'no local branch, no remote branch')
})

test('a packed branch spelled like the default branch is kept, since deleting it would take the default', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  must(['switch', '-q', '--detach'], made.main)
  must(['update-ref', '-d', 'refs/heads/master'], made.main)
  must(['branch', 'Master', made.head], made.main)
  packed(made)
  must(['update-ref', 'refs/heads/master', made.head], made.main)
  const { message } = await clean(made, { pr: { branch: 'Master' } })
  assert.equal(message, 'kept the local branch: it is the default branch, no remote branch')
  assert.notEqual(git(['rev-parse', '-q', '--verify', 'refs/heads/master'], made.main), null)
})

for (const setting of ['core.ignorecase', 'extensions.refstorage']) {
  test(`a local branch is retried when ${setting} cannot be read`, async t => {
    const made = repository(t)
    const failing = (args, cwd) => (args.at(-1) === setting ? null : git(args, cwd))
    const outcome = await clean(made, { git: failing })
    assert.equal(outcome.settled, false)
    assert.match(outcome.message, /the repository could not be read/)
    assert.equal(local(made), made.head)
  })
}

test('several stored spellings with none exact are all kept', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  must(['branch', 'owner/fix', made.head], made.main)
  packed(made)
  must(['update-ref', 'refs/heads/OWNER/fix', made.head], made.main)
  packed(made)
  const { message, settled } = await clean(made, { pr: { branch: PR_BRANCH } })
  assert.equal(message, 'kept the local branch: several branches match its name, no remote branch')
  assert.equal(settled, true)
  assert.equal(localRefs(made).filter(ref => ref === FOLDED).length, 2)
})

test('a branch a worktree takes under another case just before the delete is put back', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  underAnotherCase(made)
  const taking = (args, cwd) => {
    if (args[0] === 'branch' && args[1] === '-D') must(['worktree', 'add', '-q', join(made.dir, 'other'), 'Owner/fix'], made.main)
    return git(args, cwd)
  }
  const { message } = await clean(made, { pr: { branch: PR_BRANCH }, git: taking })
  assert.equal(message, 'kept the local branch: a worktree is using it, no remote branch')
  assert.equal(git(['rev-parse', '-q', '--verify', 'refs/heads/owner/fix'], made.main), made.head)
})

test('a branch that cannot be put back is reported as deleted', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  underAnotherCase(made)
  const taking = (args, cwd) => {
    if (args[0] === 'update-ref') return null
    if (args[0] === 'branch' && args[1] === '-D') must(['worktree', 'add', '-q', join(made.dir, 'other'), 'Owner/fix'], made.main)
    return git(args, cwd)
  }
  const { message } = await clean(made, { pr: { branch: PR_BRANCH }, git: taking })
  assert.match(message, /^Deleted branch owner\/fix \(was [0-9a-f]+\), which a worktree had just taken, no remote branch$/i)
})

test('an unreadable worktree state file keeps the local branch and still cleans up origin', async t => {
  const made = repository(t)
  mkdirSync(join(made.main, '.git', 'BISECT_START'))
  const { message, settled } = await clean(made)
  assert.equal(message, 'kept the local branch: the worktrees could not be listed, deleted the remote branch')
  assert.equal(settled, false)
})

test('settings that could not be removed are removed on the next try', async t => {
  const made = repository(t)
  underAnotherCase(made)
  packed(made)
  if (git(['config', '--type=bool', 'core.ignorecase'], made.main) !== 'true') return t.skip('the filesystem tells the two names apart')
  let failures = 1
  const locked = (args, cwd) => (args.includes('--remove-section') && failures-- > 0 ? null : git(args, cwd))
  const attempt = removal(made, { git: locked })
  const first = await attempt({ branch: PR_BRANCH })
  assert.equal(first.settled, false)
  assert.match(first.message, /but its settings could not be removed/)
  const second = await attempt({ branch: PR_BRANCH })
  assert.equal(second.message, 'no local branch, no remote branch')
  assert.equal(git(['config', `branch.${PR_BRANCH}.remote`], made.main), null)
})

test('leftover settings are retried while they cannot be removed', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  must(['config', `branch.${PR_BRANCH}.remote`, 'origin'], made.main)
  const locked = (args, cwd) => (args.includes('--remove-section') ? null : git(args, cwd))
  const outcome = await clean(made, { pr: { branch: PR_BRANCH }, git: locked })
  assert.equal(outcome.message, 'no local branch, but its settings could not be removed, no remote branch')
  assert.equal(outcome.settled, false)
})

test('settings of a branch whose name only starts the same are not taken for leftovers', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  must(['config', `branch.${PR_BRANCH}.v2.remote`, 'origin'], made.main)
  const { message } = await clean(made, { pr: { branch: PR_BRANCH } })
  assert.equal(message, 'no local branch, no remote branch')
})

test('a stored name that differs in the case of a non-ASCII letter is found', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  must(['branch', 'ö/first', 'master'], made.main)
  must(['branch', 'Ö/fix', made.head], made.main)
  const { message } = await clean(made, { pr: { branch: 'Ö/fix' } })
  assert.match(message, /^Deleted branch ö\/fix/i)
  assert.ok(!localRefs(made).includes('refs/heads/ö/fix'))
})

test('a local branch stays when its tip cannot be read', async t => {
  const made = repository(t)
  const failing = (args, cwd) => (args.includes('--verify') ? null : git(args, cwd))
  const outcome = await clean(made, { git: failing })
  assert.match(outcome.message, /could not be compared/)
  assert.equal(local(made), made.head)
})

test('settings without a branch are left alone where case is not ignored', async t => {
  const made = repository(t)
  must(['config', 'core.ignorecase', 'false'], made.main)
  must(['config', `branch.${PR_BRANCH}.remote`, 'origin'], made.main)
  await clean(made, { pr: { branch: PR_BRANCH } })
  assert.equal(must(['config', `branch.${PR_BRANCH}.remote`], made.main), 'origin')
})

test('settings are retried when they cannot be listed', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  const failing = (args, cwd) => (args.includes('--list') && args[0] === 'config' ? null : git(args, cwd))
  const outcome = await clean(made, { pr: { branch: PR_BRANCH }, git: failing })
  assert.equal(outcome.settled, false)
})

test('a setting for the branch outside this repository does not keep the cleanup unsettled', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  const global = join(made.dir, 'global')
  writeFileSync(global, `[branch "${PR_BRANCH}"]\n\tremote = origin\n`)
  const withGlobal = (args, cwd) => git(['-c', `include.path=${global}`, ...args], cwd)
  const outcome = await clean(made, { pr: { branch: PR_BRANCH }, git: withGlobal })
  assert.equal(outcome.message, 'no local branch, no remote branch')
  assert.equal(outcome.settled, true)
})

test('a review that no longer holds the pull request removes no leftover settings', async t => {
  const made = onlyWhereCaseIsIgnored(t)
  if (!made) return
  must(['config', `branch.${PR_BRANCH}.remote`, 'origin'], made.main)
  await clean(made, { pr: { branch: PR_BRANCH }, owns: () => false })
  assert.equal(must(['config', `branch.${PR_BRANCH}.remote`], made.main), 'origin')
})
