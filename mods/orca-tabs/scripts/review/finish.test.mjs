import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { isIdleReply, isOnAnotherBranch, lastLineOf, linesOf, markReviewTree, openPathsOf, programIn, pruneCacheTree, removeReviewTree, reviewTreeRemoval, tabStateOf, watchReview, watchTimings } from './finish.mjs'
import { tempDir } from '../../../../skills/temp-dir.mjs'

const URL = 'https://github.com/acme/app/pull/7'
const OPEN = { open: true, merged: false }
const MERGED = { open: false, merged: true }

const inTurn = values => {
  let turn = 0
  return () => values[Math.min(turn++, values.length - 1)]
}

const watch = async (over = {}) => {
  const calls = []
  const outcome = await watchReview({
    checks: 6,
    pause: async () => calls.push('pause'),
    ownsClaim: () => true,
    tabState: () => 'open',
    isIdle: () => true,
    pull: () => MERGED,
    movedOn: () => false,
    closeTab: () => Boolean(calls.push('close')),
    releaseTab: () => true,
    cleanUp: () => {
      calls.push('clean')
      return { settled: true, message: 'cleaned' }
    },
    ...over
  })
  return { outcome, calls, pauses: calls.filter(call => call === 'pause').length, did: calls.filter(call => call !== 'pause') }
}

test('a merged review closes its tab, then cleans up, after two idle checks', async () => {
  const { outcome, calls } = await watch()
  assert.deepEqual(calls, ['pause', 'pause', 'close', 'clean'])
  assert.equal(outcome, 'closed the tab; cleaned')
})

test('a reviewer that is still writing keeps its tab until it is idle twice in a row', async () => {
  const { pauses, did } = await watch({ isIdle: inTurn([true, false, true, true]) })
  assert.equal(pauses, 4)
  assert.deepEqual(did, ['close', 'clean'])
})

test('an idle review of an open pull request stays open, and the watch ends', async () => {
  const { outcome, pauses, did } = await watch({ pull: () => OPEN })
  assert.equal(outcome, null)
  assert.equal(pauses, 6)
  assert.deepEqual(did, [])
})

test('a pull request that cannot be read is read again', async () => {
  const { pauses, did } = await watch({ pull: inTurn([null, OPEN, MERGED]) })
  assert.equal(pauses, 4)
  assert.deepEqual(did, ['close', 'clean'])
})

test('nothing is touched once another review owns the pull request', async () => {
  const { pauses, did } = await watch({ ownsClaim: () => false })
  assert.equal(pauses, 1)
  assert.deepEqual(did, [])
})

test('a claim lost while the tab closed stops the cleanup', async () => {
  const { pauses, did } = await watch({ ownsClaim: inTurn([true, true, false]) })
  assert.equal(pauses, 3)
  assert.deepEqual(did, ['close'])
})

test('an unreadable claim or an unreachable Orca waits', async () => {
  assert.deepEqual((await watch({ ownsClaim: () => null })).did, [])
  assert.deepEqual((await watch({ tabState: () => 'unknown' })).did, [])
})

test('a tab closed by hand is still cleaned up after the merge', async () => {
  const { outcome, did } = await watch({ tabState: () => 'gone', isIdle: () => assert.fail('no tab'), pull: inTurn([OPEN, MERGED]) })
  assert.deepEqual(did, ['clean'])
  assert.equal(outcome, 'the tab was already closed; cleaned')
})

test('a tab Orca does not close is tried again before any cleanup', async () => {
  const { pauses, did } = await watch({ closeTab: inTurn([false, true]) })
  assert.equal(pauses, 3)
  assert.deepEqual(did, ['clean'])
})

test('a cleanup that is not settled is tried again, up to a limit', async () => {
  const later = await watch({ tabState: inTurn(['open', 'open', 'gone']), cleanUp: inTurn([{ settled: false, message: 'busy' }, { settled: true, message: 'cleaned' }]) })
  assert.equal(later.outcome, 'closed the tab; cleaned')
  assert.equal(later.pauses, 3)
  const never = await watch({ checks: 50, tabState: () => 'gone', cleanUp: () => ({ settled: false, message: 'busy' }) })
  assert.equal(never.outcome, 'the tab was already closed; busy')
  assert.equal(never.pauses, 10)
})

test('a merge request that is being merged is read again', async () => {
  const { pauses, did } = await watch({ pull: inTurn([{ open: false, merged: false, merging: true }, MERGED]) })
  assert.equal(pauses, 3)
  assert.deepEqual(did, ['close', 'clean'])
})

test('the watch checks once a minute for seven days unless told otherwise', () => {
  assert.deepEqual(watchTimings({}), { pollMs: 60_000, checks: 10_080 })
  assert.deepEqual(watchTimings({ ORCA_TABS_WATCH_POLL_MS: '10', ORCA_TABS_WATCH_MS: '95' }), { pollMs: 10, checks: 10 })
})

const failing = fields => () => {
  throw Object.assign(new Error('lsof failed'), fields)
}

const listing = ({ cwd = () => 'folders', files = () => 'files' }) => openPathsOf(tmpdir(), args => (args.includes('cwd') ? cwd() : files()))

test('only finished listings of folders and open files are trusted', () => {
  assert.equal(listing({}), 'folders\nfiles')
  assert.equal(listing({ cwd: failing({ status: 1, stdout: 'some' }) }), 'some\nfiles')
  assert.equal(listing({ files: failing({ status: 1, stdout: '' }) }), 'folders\n')
  assert.equal(listing({ cwd: failing({ status: 1, stdout: '' }) }), null)
  for (const broken of [{ status: null, code: 'ETIMEDOUT', stdout: 'part' }, { status: 2, stdout: 'part' }]) {
    assert.equal(listing({ cwd: failing(broken) }), null)
    assert.equal(listing({ files: failing(broken) }), null)
  }
})

test('an unreadable tab breaks the run of idle checks', async () => {
  const { pauses } = await watch({ tabState: inTurn(['open', 'unknown', 'open']) })
  assert.equal(pauses, 4)
})

test('a command reports its last line, or why it has none', async () => {
  const options = { cwd: tmpdir(), timeoutMs: DEADLINE_MS }
  assert.equal(await lastLineOf('sh', ['-c', 'echo one; echo two'], options), 'two')
  assert.equal(await lastLineOf('sh', ['-c', 'true'], options), 'sh said nothing')
  assert.match(await lastLineOf('no-such-command', [], options), /^no-such-command did not run: /)
})

test('a list is every line of a command that succeeded, and nothing from one that failed', async () => {
  const options = { cwd: tmpdir(), timeoutMs: DEADLINE_MS }
  assert.deepEqual(await linesOf('sh', ['-c', 'echo /a; echo; echo /b'], options), ['/a', '/b'])
  assert.deepEqual(await linesOf('sh', ['-c', 'true'], options), [])
  assert.equal(await linesOf('sh', ['-c', 'echo /a; exit 1'], options), null)
  assert.equal(await linesOf('no-such-command', [], options), null)
  assert.equal(await linesOf('sh', ['-c', 'sleep 30'], { cwd: tmpdir(), timeoutMs: 200 }), null)
})

test('a command that outlives its time is killed with its children', async () => {
  const started = Date.now()
  assert.equal(await lastLineOf('sh', ['-c', 'sleep 30; echo late'], { cwd: tmpdir(), timeoutMs: 200 }), 'sh said nothing')
  assert.ok(Date.now() - started < DEADLINE_MS)
})

test('a review tree that cannot be marked is reported, not thrown', t => {
  const logged = t.mock.method(console, 'error', () => {})
  markReviewTree({ tree: '/trees/review-7', git: () => null })
  assert.match(logged.mock.calls[0].arguments[0], /\/trees\/review-7 will not be removed by itself/)
})

test('every plain shell is ignored, in a symlinked worktree too', t => {
  const { dir, tree } = checkout(t)
  const link = join(dir, 'link')
  symlinkSync(tree, link)
  for (const shell of ['fish', 'zsh', 'bash', 'sh', 'dash', 'login']) {
    assert.equal(programIn(tree, `p1\nc${shell}\nfcwd\nn${tree}`, () => `-/bin/${shell} -l`), null, shell)
  }
  assert.equal(programIn(link, `p1\ncclaude\nfcwd\nn${tree}`, () => ''), 'claude')
})

test('a reviewer waiting on a person is not idle', () => {
  assert.equal(isIdleReply({ ok: false, result: { wait: { satisfied: true } } }), false)
  assert.equal(isIdleReply({ ok: true, result: { wait: { satisfied: true } } }), true)
  assert.equal(isIdleReply({ ok: true, result: { wait: { satisfied: false, blockedReason: 'question' } } }), false)
  assert.equal(isIdleReply({ ok: true }), false)
  assert.equal(isIdleReply({ ok: false, error: { code: 'timeout' } }), false)
})

const IDLE = () => '-/opt/homebrew/bin/fish -l'

test('a program counts as in the worktree by its folder, an idle shell does not', t => {
  const { tree } = checkout(t)
  assert.equal(programIn(tree, `p1\ncfish\nfcwd\nn${tree}\np2\ncclaude\nfcwd\nn${tree}-2`, IDLE), null)
  assert.equal(programIn(tree, `p1\ncfish\nfcwd\nn/\np2\ncclaude\nfcwd\nn${tree}`, IDLE), 'claude')
  assert.equal(programIn(tree, `p2\ncnode\nfcwd\nn${tree}/src`, IDLE), 'node')
})

test('a shell is idle only when it was given nothing to run', t => {
  const { tree } = checkout(t)
  const held = args => programIn(tree, `p9\ncbash\nfcwd\nn${tree}`, pid => (pid === '9' ? args : ''))
  for (const args of ['bash', '-bash', '-/bin/zsh -il', 'fish --login --interactive', '-/opt/homebrew/bin/fish -l -C function __orca_cwd_report --on-event fish_prompt\n  set x "$PWD"\nend', '/bin/bash --rcfile /Users/a/Application Support/orca/shell-ready/bash/rcfile', 'bash -l --rcfile /d/shell-ready/bash/rcfile -i']) {
    assert.equal(held(args), null, args)
  }
  for (const args of ['bash deploy.sh', 'sh -c npm test', '/bin/zsh -c source x && run', 'bash -l deploy.sh', 'bash --norc -x run', 'bash -s', 'sh -c', 'fish -C set x deploy.fish', 'fish -l -C set x -c sleep 9', 'bash -C function __orca_x', 'bash --rcfile /a/rc deploy.sh', 'bash --rcfile /d/shell-ready/bash/rcfile deploy.sh', 'sh --rcfile /d/shell-ready/bash/rcfile', 'fish --init-command set x', '']) {
    assert.equal(held(args), 'bash', args)
  }
  assert.equal(programIn(tree, `p1\nclogin\nfcwd\nn${tree}`, () => 'login -pf me'), null)
})

test('only a stale handle or a disconnected tab counts as gone', () => {
  assert.equal(tabStateOf({ ok: true, result: { terminal: { connected: true } } }), 'open')
  assert.equal(tabStateOf({ ok: true, result: { terminal: { connected: false } } }), 'gone')
  assert.equal(tabStateOf({ ok: true, result: { terminal: { connected: true, orphaned: true } } }), 'gone')
  assert.equal(tabStateOf({ ok: false, error: { code: 'terminal_handle_stale' } }), 'gone')
  assert.equal(tabStateOf({ ok: false, error: { code: 'runtime_unavailable' } }), 'unknown')
  assert.equal(tabStateOf({ ok: false }), 'unknown')
})

const git = (args, cwd) => {
  const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' })
  return ran.status === 0 ? ran.stdout.trim() : null
}

const must = (args, cwd) => {
  const out = git(args, cwd)
  assert.notEqual(out, null, args.join(' '))
  return out
}

const checkout = (t, { created = true } = {}) => {
  const dir = realpathSync(tempDir('review-finish-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const main = join(dir, 'app')
  const tree = join(dir, 'review-7')
  mkdirSync(main)
  must(['init', '-q', '-b', 'master'], main)
  writeFileSync(join(main, 'file'), 'one')
  must(['add', 'file'], main)
  must(['commit', '-q', '-m', 'first'], main)
  must(['worktree', 'add', '-q', '-b', 'fix', tree], main)
  must(['commit', '-q', '--allow-empty', '-m', 'fix'], tree)
  if (created) markReviewTree({ tree, git })
  return { dir, main, tree, head: must(['rev-parse', 'HEAD'], tree) }
}

const workspaceWith = childWorktreeIds => ({ ok: true, result: { worktree: { childWorktreeIds } } })

const removal = ({ main, tree, head }, over = {}) =>
  removeReviewTree({
    tree,
    main,
    forge: 'github',
    number: '7',
    pr: { open: false, merged: true, branch: 'fix', head },
    git,
    openPaths: () => 'p1\ncfish\nfcwd\nn/',
    argsOf: IDLE,
    listAgents: () => ({ ok: true, result: { agents: [] } }),
    listTabs: () => ({ ok: true, result: { terminals: [] } }),
    reviewClaims: () => [{ handle: 'term_review' }],
    showTree: () => workspaceWith([]),
    removeTree: () => ({ ok: git(['worktree', 'remove', tree], main) !== null }),
    ...over
  })

const remove = (made, over) => removal(made, over).message

const hasBranch = main => git(['rev-parse', '-q', '--verify', 'refs/heads/fix'], main) !== null

test('a clean review worktree goes, and its branch is left to the branch cleanup', t => {
  const made = checkout(t)
  assert.equal(remove(made), `removed ${made.tree}`)
  assert.equal(existsSync(made.tree), false)
  assert.equal(hasBranch(made.main), true)
})

test('a review worktree behind the merged head is removed', t => {
  const made = checkout(t)
  must(['commit', '-q', '--allow-empty', '-m', 'later'], made.tree)
  const head = must(['rev-parse', 'HEAD'], made.tree)
  must(['reset', '-q', '--hard', 'HEAD~1'], made.tree)
  assert.match(remove({ ...made, head }), /^removed \S+$/)
})

test('a worktree the review did not create is kept, whatever its name', t => {
  const made = checkout(t, { created: false })
  assert.match(remove(made), /the review did not create it$/)
  assert.equal(existsSync(made.tree), true)
})

test('a merged head that was never fetched is fetched first', t => {
  const made = checkout(t)
  const fork = join(made.dir, 'remote')
  must(['clone', '-q', '--bare', made.main, fork], made.dir)
  must(['remote', 'add', 'origin', fork], made.main)
  const tip = must(['commit-tree', `${made.head}^{tree}`, '-p', made.head, '-m', 'pushed elsewhere'], fork)
  must(['update-ref', 'refs/pull/7/head', tip], fork)
  assert.match(remove({ ...made, head: tip }), /^removed \S+$/)
})

const KEPT = {
  'was closed without merging': made => ({ pr: { open: false, merged: false, branch: 'fix', head: made.head } }),
  'an untracked file': made => { writeFileSync(join(made.tree, 'notes'), 'x') },
  'an edit hidden from git status': made => {
    must(['update-index', '--skip-worktree', 'file'], made.tree)
    writeFileSync(join(made.tree, 'file'), 'two')
  },
  'a commit the pull request lacks': made => { must(['commit', '-q', '--allow-empty', '-m', 'unpushed'], made.tree) },
  'another branch': made => { must(['switch', '-q', '-c', 'other'], made.tree) },
  'the branch of a fork': made => ({ pr: { open: false, merged: true, branch: null, head: made.head } }),
  'no known head': () => ({ pr: { open: false, merged: true, branch: 'fix' } }),
  'an unknown merged commit': () => ({ pr: { open: false, merged: true, branch: 'fix', head: 'a'.repeat(40) } }),
  'an edit to an assume-unchanged file': made => {
    must(['update-index', '--assume-unchanged', 'file'], made.tree)
    writeFileSync(join(made.tree, 'file'), 'two')
  },
  'an ignored .env': made => {
    writeFileSync(join(made.main, '.git', 'info', 'exclude'), '.env\n')
    writeFileSync(join(made.tree, '.env'), 'KEY=1')
  },
  'a program running in it': made => ({ openPaths: () => `p1\ncclaude\nfcwd\nn${made.tree}` }),
  'programs that cannot be listed': () => ({ openPaths: () => null }),
  'an agent chat': made => ({ listAgents: () => ({ ok: true, result: { agents: [{ kind: 'chat', worktreeId: `id::${made.tree}` }] } }) }),
  'agents that cannot be listed': () => ({ listAgents: () => ({ ok: false }) }),
  'a partial list of agents': () => ({ listAgents: () => ({ ok: true, result: { truncated: true, agents: [] } }) }),
  'a tab that is a review': () => ({ listTabs: () => ({ ok: true, result: { terminals: [{ handle: 'term_review' }] } }) }),
  'tabs that cannot be listed': () => ({ listTabs: () => ({ ok: false }) }),
  'a partial list of tabs': () => ({ listTabs: () => ({ ok: true, result: { truncated: true, terminals: [] } }) }),
  'a child workspace': () => ({ showTree: () => workspaceWith(['id::/w/child']) }),
  'a workspace that cannot be shown': () => ({ showTree: () => ({ ok: false }) }),
  'a workspace shown with no list of children': () => ({ showTree: () => ({ ok: true, result: { worktree: {} } }) }),
  'a review still starting': () => ({ reviewClaims: () => [{ at: Date.now() }] }),
  'a removal still under way': () => ({ removeTree: () => ({ ok: true }) }),
  'a removal Orca refuses': () => ({ removeTree: () => ({ ok: false, error: { message: 'busy' } }) })
}

const TRIED_AGAIN = new Set([
  'no known head',
  'an unknown merged commit',
  'a program running in it',
  'programs that cannot be listed',
  'a child workspace',
  'a workspace that cannot be shown',
  'a workspace shown with no list of children',
  'an agent chat',
  'agents that cannot be listed',
  'a partial list of agents',
  'a tab that is a review',
  'tabs that cannot be listed',
  'a partial list of tabs',
  'a review still starting',
  'a removal still under way',
  'a removal Orca refuses'
])

for (const [why, prepare] of Object.entries(KEPT)) {
  test(`a review worktree is kept: ${why}`, t => {
    const made = checkout(t)
    const { message, settled } = removal(made, prepare(made))
    assert.match(message, /^kept /)
    assert.equal(settled, !TRIED_AGAIN.has(why))
    assert.equal(existsSync(made.tree), true)
    assert.equal(hasBranch(made.main), true)
  })
}

for (const name of ['node_modules', 'dist', 'build', 'coverage', '.nyc_output', '.next', '.turbo', '.cache', '.eslintcache', '.DS_Store']) {
  test(`an ignored ${name} does not keep a worktree`, t => {
    const made = checkout(t)
    writeFileSync(join(made.main, '.git', 'info', 'exclude'), `${name}\n`)
    mkdirSync(join(made.tree, name))
    writeFileSync(join(made.tree, name, 'x'), '')
    assert.match(remove(made, { removeTree: () => ({ ok: git(['worktree', 'remove', '--force', made.tree], made.main) !== null }) }), /^removed/)
  })
}

test('a review that starts while the tabs are listed keeps the worktree', t => {
  const made = checkout(t)
  let claim = { at: Date.now() }
  const listTabs = () => {
    claim = { handle: 'term_late' }
    return { ok: true, result: { terminals: [] } }
  }
  assert.match(remove(made, { listTabs, reviewClaims: () => [claim] }), /: a review is starting$/)
})

test('a review recorded between the first claims read and the listing keeps the worktree', t => {
  const made = checkout(t)
  let claims = []
  const listTabs = () => {
    claims = [{ handle: 'term_late' }]
    return { ok: true, result: { terminals: [{ handle: 'term_late' }] } }
  }
  assert.match(remove(made, { listTabs, reviewClaims: () => claims }), /: one of its tabs is a review$/)
})

test('a shell tab that is no review does not keep a worktree', t => {
  const made = checkout(t)
  const listTabs = path => ({ ok: true, result: { terminals: path === made.tree ? [{ handle: 'term_shell' }] : [{ handle: 'term_review' }] } })
  assert.match(remove(made, { listTabs }), /^removed/)
})

test('a terminal agent here, or a chat elsewhere, does not keep a worktree', t => {
  const made = checkout(t)
  const agents = [{ kind: 'terminal', worktreeId: `id::${made.tree}` }, { kind: 'chat', worktreeId: `id::${made.tree}-2` }]
  assert.match(remove(made, { listAgents: () => ({ ok: true, result: { agents } }) }), /^removed/)
})

const recording = calls => (args, cwd) => {
  calls.push(args[0])
  return git(args, cwd)
}

test('a merged head already here is not fetched', t => {
  const made = checkout(t)
  const calls = []
  remove(made, { git: recording(calls) })
  assert.ok(calls.includes('cat-file'))
  assert.ok(!calls.includes('fetch'))
})

for (const [forge, ref] of [['github', 'refs/pull/7/head'], ['gitlab', 'refs/merge-requests/7/head']]) {
  test(`a merged head is fetched from the remote of the branch on ${forge}`, t => {
    const made = checkout(t)
    const fork = join(made.dir, 'remote')
    must(['clone', '-q', '--bare', made.main, fork], made.dir)
    must(['remote', 'add', 'mine', fork], made.main)
    must(['config', 'branch.fix.remote', 'mine'], made.main)
    const tip = must(['commit-tree', `${made.head}^{tree}`, '-p', made.head, '-m', 'pushed elsewhere'], fork)
    must(['update-ref', ref, tip], fork)
    assert.match(remove({ ...made, head: tip }, { forge }), /^removed \S+$/)
  })
}

const laterRemoval = (made, over) =>
  reviewTreeRemoval({
    tree: made.tree,
    main: made.main,
    forge: 'github',
    number: '7',
    git,
    openPaths: () => 'p1\ncfish\nfcwd\nn/',
    argsOf: IDLE,
    listAgents: () => ({ ok: true, result: { agents: [] } }),
    listTabs: () => ({ ok: true, result: { terminals: [] } }),
    reviewClaims: () => [],
    showTree: () => workspaceWith([]),
    ...over
  })

test('a removal that finishes late is still reported as removed', t => {
  const made = checkout(t)
  const pr = { open: false, merged: true, branch: 'fix', head: made.head }
  const remover = laterRemoval(made, { removeTree: () => ({ ok: true }) })
  assert.equal(remover(pr).settled, false)
  must(['worktree', 'remove', made.tree], made.main)
  assert.deepEqual(remover(pr), { settled: true, message: `removed ${made.tree}` })
})

test('a worktree removed by someone else is reported as gone', t => {
  const made = checkout(t)
  must(['worktree', 'remove', made.tree], made.main)
  assert.equal(laterRemoval(made, {})({ branch: 'fix' }).message, `${made.tree} was already gone`)
})

const prune = (made, over = {}) =>
  pruneCacheTree({
    list: async () => [made.tree],
    git,
    openPaths: () => 'p1\ncfish\nfcwd\nn/',
    argsOf: IDLE,
    listAgents: () => ({ ok: true, result: { agents: [] } }),
    prune: async () => 'removed 1, kept 0, skipped 0',
    ...over
  })

test('the loop-review tree is pruned only when nothing in it is at risk', async t => {
  const made = checkout(t)
  const never = async () => assert.fail('pruned')
  assert.deepEqual(await prune(made), { settled: true, message: 'removed 1, kept 0, skipped 0' })
  const used = await prune(made, { openPaths: () => `p2\ncnode\nfcwd\nn${made.tree}`, prune: never })
  assert.deepEqual(used, { settled: false, message: `kept ${made.tree}: node is running in it` })
  writeFileSync(join(made.tree, '.env'), 'KEY=1')
  assert.deepEqual(await prune(made, { prune: never }), { settled: true, message: `kept ${made.tree}: it has uncommitted changes` })
})

test('a prune that did not finish is tried again', async t => {
  const made = checkout(t)
  const after = async line => (await prune(made, { prune: async () => line })).settled
  assert.equal(await after('no loop-review trees for this pull request under /c'), true)
  assert.equal(await after('removed 0, kept 1, skipped 0'), true)
  assert.equal(await after('removed 0, kept 0, skipped 1'), false)
  assert.equal(await after('loop-review-prune did not run: ENOENT'), false)
  assert.equal(await after('loop-review-prune said nothing'), false)
})

const POLL_MS = 50
const PRUNER = join(import.meta.dirname, '../../../../bin/loop-review-prune')
const DEADLINE_MS = 20_000

const until = async condition => {
  const deadline = Date.now() + DEADLINE_MS
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'the watcher did not finish')
    await sleep(POLL_MS)
  }
}

const startWatched = (t, over = {}) => {
  const made = checkout(t)
  must(['remote', 'add', 'origin', 'git@github.com:acme/app.git'], made.main)
  const at = name => join(made.dir, name)
  must(['init', '-q', '--bare', '-b', 'master', at('acme/app.git')], made.dir)
  must(['push', '-q', at('acme/app.git'), 'master', 'fix'], made.main)
  writeFileSync(at('ssh'), `#!/bin/sh\nfor last; do :; done\ncd '${made.dir}' && eval "$last"\n`, { mode: 0o755 })
  const [bin, state, calls, merged, waiting] = ['bin', 'state', 'calls', 'merged', 'waiting'].map(at)
  mkdirSync(bin)
  const cached = at('cache/github.com/acme/app/7')
  mkdirSync(cached, { recursive: true })
  must(['init', '-q'], cached)
  const fake = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  const pr = pullState => JSON.stringify({ url: URL, state: pullState, headRefName: 'fix', headRefOid: made.head, isCrossRepository: false })
  fake('gh', `[ -e '${at('broken')}' ] && exit 1
case "$1 $2" in 'api --hostname' | 'pr list') echo 0; exit 0 ;; esac
if [ -e '${merged}' ]; then echo '${pr('MERGED')}'; else echo '${pr('OPEN')}'; fi`)
  fake('loop-review-prune', `case "$*" in *--list) exec '${PRUNER}' "$@" ;; esac
if [ -e '${at('takeover')}' ]; then for claim in '${state}'/reviews/*.json; do echo '{"token":"other"}' > "$claim"; done; fi
echo "prune $*" >> '${calls}'; echo 'removed 0, kept 0, skipped 0'`)
  fake('orca', `echo "$*" >> '${calls}'
case "$1 $2" in
  'agent launch') echo '{"ok":true,"result":{"outcome":{"handle":"term_1"}}}' ;;
  'agent list') echo '{"ok":true,"result":{"agents":[]}}' ;;
  'worktree show') echo '{"ok":true,"result":{"worktree":{"childWorktreeIds":[]}}}' ;;
  'terminal list') if [ -e '${at('hosting')}' ] && [ "$4" = 'path:${made.tree}' ]; then echo '{"ok":true,"result":{"terminals":[{"handle":"term_9"}]}}'; else echo '{"ok":true,"result":{"terminals":[]}}'; fi ;;
  'terminal show') echo '{"ok":true,"result":{"terminal":{"connected":true}}}' ;;
  'terminal wait') if [ -e '${waiting}' ]; then echo '{"ok":true,"result":{"wait":{"satisfied":false}}}'; exit 1; else echo '{"ok":true,"result":{"wait":{"satisfied":true}}}'; fi ;;
  'worktree rm') [ -z "$ORCA_TERMINAL_HANDLE$ORCA_PANE_KEY" ] && git -C '${made.main}' worktree remove '${made.tree}' && echo '{"ok":true}' ;;
  *) echo '{"ok":true}' ;;
esac`)
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    CLAUDE_CONFIG_DIR: at('claude'),
    ORCA_WORKTREE_ID: '',
    ORCA_TERMINAL_HANDLE: 'term_caller',
    ORCA_PANE_KEY: 'pane',
    ORCA_TABS_STATE_DIR: state,
    LOOP_REVIEW_CACHE: at('cache'),
    GIT_SSH_COMMAND: at('ssh'),
    GIT_SSH_VARIANT: 'simple',
    ORCA_TABS_WATCH: '',
    ORCA_TABS_WATCH_MS: String(DEADLINE_MS),
    ORCA_TABS_WATCH_POLL_MS: String(POLL_MS),
    ...over
  }
  const started = spawnSync(process.execPath, [join(import.meta.dirname, 'claude', 'start.mjs'), `--target=${URL}`], { cwd: made.tree, encoding: 'utf8', env })
  assert.equal(started.status, 0, started.stdout + started.stderr)
  const seen = () => readFileSync(calls, 'utf8')
  const times = text => seen().split(text).length - 1
  const log = join(state, 'finished.log')
  const finished = () => existsSync(log) && readFileSync(log, 'utf8').includes('; ')
  return { ...made, cached, state, log, finished, takeover: at('takeover'), hosting: at('hosting'), broken: at('broken'), merged, waiting, seen, times }
}

test('a started review closes its tab and removes its worktree by itself once merged', async t => {
  const { tree, main, log, merged, seen, times, finished } = startWatched(t)
  await until(() => times('--for tui-idle') > 2)
  assert.doesNotMatch(seen(), /terminal close|worktree rm/)
  writeFileSync(merged, '')
  await until(finished)
  assert.equal(existsSync(tree), false)
  assert.equal(hasBranch(main), false)
  assert.match(seen(), /terminal close --terminal term_1 --json\n[^]*worktree show --worktree path:\S+review-7 --json\n[^]*worktree rm --worktree path:\S+review-7 --json\n[^]*prune --pr https:/)
  assert.match(readFileSync(log, 'utf8'), /pull\/7 term_1: Deleted branch fix \(was [0-9a-f]+\)\n/)
  assert.match(readFileSync(log, 'utf8'), /pull\/7 term_1: closed the tab; removed \S+review-7; removed 0[^;]*; Deleted branch fix \(was [0-9a-f]+\), deleted the remote branch/)
  assert.equal(git(['rev-parse', '-q', '--verify', 'refs/heads/fix'], join(main, '..', 'acme', 'app.git')), null)
})

test('a worktree hosting the tab of another review is removed only once that tab is gone', async t => {
  const { tree, state, hosting, merged, seen, times, finished } = startWatched(t)
  writeFileSync(join(state, 'reviews', 'other.json'), JSON.stringify({ url: 'https://github.com/acme/app/pull/9', token: 'other', handle: 'term_9' }))
  writeFileSync(hosting, '')
  writeFileSync(merged, '')
  await until(() => times('terminal list --worktree path:') > 2)
  assert.doesNotMatch(seen(), /worktree rm/)
  assert.equal(existsSync(tree), true)
  rmSync(hosting)
  await until(finished)
  assert.equal(existsSync(tree), false)
})

test('a merged review that waits on a person keeps its tab', async t => {
  const { waiting, merged, log, seen, times, finished } = startWatched(t)
  writeFileSync(waiting, '')
  await until(() => times('--for tui-idle') > 2)
  writeFileSync(merged, '')
  const before = times('--for tui-idle')
  await until(() => times('--for tui-idle') > before + 3)
  assert.doesNotMatch(seen(), /terminal close/)
  rmSync(waiting)
  await until(finished)
})

test('a watcher stops when another review takes the claim', async t => {
  const { state, merged, seen, times } = startWatched(t)
  await until(() => times('--for tui-idle') > 1)
  const reviews = join(state, 'reviews')
  const [claim] = readdirSync(reviews).filter(name => name.endsWith('.json'))
  writeFileSync(join(reviews, claim), JSON.stringify({ url: URL, at: Date.now(), token: 'other', handle: 'term_2' }))
  await sleep(POLL_MS * 10)
  writeFileSync(merged, '')
  const before = seen()
  await sleep(POLL_MS * 10)
  assert.equal(seen(), before)
  assert.doesNotMatch(before, /terminal close/)
  assert.equal(existsSync(join(state, 'finished.log')), false)
})

test('a review that takes the claim during the cleanup keeps both branches', async t => {
  const { dir, main, takeover, merged, log, seen, finished } = startWatched(t)
  writeFileSync(takeover, '')
  writeFileSync(merged, '')
  await until(() => seen().includes('prune --pr'))
  await sleep(POLL_MS * 30)
  assert.equal(hasBranch(main), true)
  assert.notEqual(git(['rev-parse', '-q', '--verify', 'refs/heads/fix'], join(dir, 'acme', 'app.git')), null)
  assert.equal(existsSync(log), false)
})

test('a pull request that cannot be read does not end the watcher', async t => {
  const { broken, merged, log, seen, times, finished } = startWatched(t)
  await until(() => times('--for tui-idle') > 1)
  writeFileSync(broken, '')
  const before = times('--for tui-idle')
  await until(() => times('--for tui-idle') > before + 3)
  writeFileSync(merged, '')
  rmSync(broken)
  await until(finished)
  assert.match(seen(), /worktree rm/)
})

test('a worktree removed by hand is reported as gone', async t => {
  const { tree, main, merged, log, seen, finished } = startWatched(t)
  must(['worktree', 'remove', tree], main)
  writeFileSync(merged, '')
  await until(finished)
  assert.match(readFileSync(log, 'utf8'), /review-7 was already gone; removed 0/)
  assert.doesNotMatch(seen(), /worktree rm/)
})

test('a review started with the watch off is not watched', async t => {
  const { seen } = startWatched(t, { ORCA_TABS_WATCH: 'off' })
  await sleep(POLL_MS * 10)
  assert.doesNotMatch(seen(), /terminal wait|terminal show/)
})

test('a program running in the worktree holds the removal until it ends', async t => {
  const { tree, merged, log, seen, times, finished } = startWatched(t)
  const program = spawn('sleep', ['30'], { cwd: tree, stdio: 'ignore' })
  t.after(() => program.kill())
  writeFileSync(merged, '')
  await until(() => times('prune --pr') > 0)
  assert.doesNotMatch(seen(), /worktree rm/)
  assert.equal(existsSync(tree), true)
  program.kill()
  await until(finished)
  assert.equal(existsSync(tree), false)
})

for (const command of ['rev-parse', 'status', 'ls-files']) {
  test(`a review worktree is kept when git ${command} fails`, t => {
    const made = checkout(t)
    const failingGit = (args, cwd) => (args[0] === command ? null : git(args, cwd))
    assert.match(remove(made, { git: failingGit }), /^kept /)
    assert.equal(existsSync(made.tree), true)
  })
}

for (const [who, command, args] of [
  ['a process holding one of its files open', 'tail', tree => ['-f', join(tree, 'file')]],
  ['a shell running a script', 'sh', () => ['-c', 'sleep 30; true']]
]) {
  test(`${who} holds the removal until it ends`, async t => {
    const { tree, dir, merged, log, seen, times, finished } = startWatched(t)
    const program = spawn(command, args(tree), { cwd: command === 'sh' ? tree : dir, stdio: 'ignore', detached: true })
    const stop = () => {
      try {
        process.kill(-program.pid, 'SIGKILL')
      } catch {}
    }
    t.after(stop)
    writeFileSync(merged, '')
    await until(() => times('prune --pr') > 0)
    assert.doesNotMatch(seen(), /worktree rm/)
    stop()
    await until(finished)
    assert.equal(existsSync(tree), false)
  })
}

test('a program running in the loop-review tree holds the prune until it ends', async t => {
  const { cached, merged, log, seen, times, finished } = startWatched(t)
  const program = spawn('sleep', ['30'], { cwd: cached, stdio: 'ignore' })
  t.after(() => program.kill())
  writeFileSync(merged, '')
  await until(() => times('worktree rm') > 0)
  await sleep(POLL_MS * 10)
  assert.doesNotMatch(seen(), /prune --pr/)
  assert.equal(finished(), false)
  program.kill()
  await until(finished)
  assert.match(seen(), /prune --pr/)
})

test('a cleanup that throws is tried again, then reported', async () => {
  const cleanUp = async () => {
    throw new Error('ENOENT')
  }
  const { outcome, pauses } = await watch({ checks: 50, tabState: () => 'gone', cleanUp })
  assert.equal(outcome, 'the tab was already closed; the cleanup failed: ENOENT')
  assert.equal(pauses, 10)
})

test('a kept tree says which check could not be made', t => {
  const made = checkout(t)
  assert.match(remove(made, { openPaths: () => null }), /: the programs running in it could not be listed$/)
  assert.match(remove(made, { listAgents: () => ({ ok: false, error: { message: 'down' } }) }), /: Orca did not list its agents: down$/)
})

test('a finished removal is not repeated against a worktree made again', t => {
  const made = checkout(t)
  const pr = { open: false, merged: true, branch: 'fix', head: made.head }
  const remover = laterRemoval(made, { removeTree: () => ({ ok: git(['worktree', 'remove', made.tree], made.main) !== null }) })
  const first = remover(pr)
  must(['worktree', 'add', '-q', made.tree, 'fix'], made.main)
  markReviewTree({ tree: made.tree, git })
  assert.deepEqual(remover(pr), first)
  assert.equal(existsSync(made.tree), true)
})

test('a tree kept for a closed pull request is looked at again once it is merged', t => {
  const made = checkout(t)
  const remover = laterRemoval(made, { removeTree: () => ({ ok: git(['worktree', 'remove', made.tree], made.main) !== null }) })
  assert.match(remover({ open: false, merged: false, branch: 'fix', head: made.head }).message, /^kept /)
  assert.match(remover({ open: false, merged: true, branch: 'fix', head: made.head }).message, /^removed /)
})

test('a removal Orca reports as failed after doing it is reported as removed', t => {
  const made = checkout(t)
  const pr = { open: false, merged: true, branch: 'fix', head: made.head }
  const removeTree = () => ({ ok: git(['worktree', 'remove', made.tree], made.main) === null, error: { message: 'timeout' } })
  const remover = laterRemoval(made, { removeTree })
  assert.equal(remover(pr).settled, false)
  assert.equal(remover(pr).message, `removed ${made.tree}`)
})

test('the pruner is not run without a listed tree', async t => {
  const made = checkout(t)
  const never = async () => assert.fail('pruned')
  assert.deepEqual(await prune(made, { list: async () => [], prune: never }), { settled: true, message: 'no loop-review tree' })
  assert.deepEqual(await prune(made, { list: async () => null, prune: never }), { settled: false, message: 'the loop-review trees could not be listed' })
})

test('a tsbuildinfo file does not keep a worktree', t => {
  const made = checkout(t)
  writeFileSync(join(made.main, '.git', 'info', 'exclude'), '*.tsbuildinfo\n')
  writeFileSync(join(made.tree, 'tsconfig.tsbuildinfo'), '{}')
  assert.match(remove(made, { removeTree: () => ({ ok: git(['worktree', 'remove', made.tree], made.main) !== null }) }), /^removed \S+$/)
})

test('an agent chat recorded under a symlinked path keeps the worktree', t => {
  const made = checkout(t)
  const link = join(made.dir, 'link')
  symlinkSync(made.tree, link)
  const chatAt = path => ({ listAgents: () => ({ ok: true, result: { agents: [{ kind: 'chat', worktreeId: `id::${path}` }] } }) })
  assert.match(remove(made, chatAt(link)), /: it has an agent chat$/)
  assert.match(remove(made, { listAgents: () => ({ ok: true, result: { agents: [{ kind: 'chat' }] } }) }), /^removed /)
})

test('an agent chat in a path that holds :: keeps the worktree', t => {
  const made = checkout(t)
  const odd = join(made.dir, 'a::b')
  symlinkSync(made.tree, odd)
  const listAgents = () => ({ ok: true, result: { agents: [{ kind: 'chat', worktreeId: `id::${odd}` }] } })
  assert.match(remove(made, { listAgents }), /: it has an agent chat$/)
})

test('a reviewer that moved to another branch keeps its tab, and the merge is still cleaned up', async () => {
  const { outcome, did } = await watch({ movedOn: () => true })
  assert.deepEqual(did, ['clean'])
  assert.equal(outcome, 'left the tab open on another branch; cleaned')
})

test('a started review whose worktree moved to another branch keeps its tab once merged', async t => {
  const { tree, state, merged, log, seen, finished } = startWatched(t)
  must(['switch', '-q', '-c', 'follow-up'], tree)
  writeFileSync(merged, '')
  await until(finished)
  assert.match(readFileSync(log, 'utf8'), /left the tab open on another branch; kept .*it is not on the branch of the pull request/)
  assert.doesNotMatch(seen(), /terminal close/)
  const [left, ...others] = readdirSync(join(state, 'reviews')).filter(name => name.endsWith('.json'))
  assert.match(left, /^[0-9a-f]{64}\.term_1\.json$/)
  assert.deepEqual(others, [])
  assert.ok(existsSync(tree))
})

test('only a different branch name counts as having moved', () => {
  const on = current => isOnAnotherBranch({ tree: 'tree', pr: { branch: 'Owner/fix' }, git: () => current })
  assert.equal(on('follow-up'), true)
  assert.equal(on('Owner/fix'), false)
  assert.equal(on('owner/fix'), false)
  assert.equal(on(''), false)
  assert.equal(on(null), false)
  assert.equal(isOnAnotherBranch({ tree: 'tree', pr: {}, git: () => 'follow-up' }), false)
})

const busyThenCleaned = () => inTurn([{ settled: false, message: 'busy' }, { settled: true, message: 'cleaned' }])

test('a tab left open is not looked at again while the cleanup is retried', async () => {
  const { outcome, did } = await watch({
    movedOn: inTurn([true, false]),
    tabState: inTurn(['open', 'open', 'open']),
    isIdle: inTurn([true, true, false]),
    cleanUp: busyThenCleaned()
  })
  assert.equal(outcome, 'left the tab open on another branch; cleaned')
  assert.deepEqual(did, [])
})

const releases = async over => {
  let released = 0
  await watch({ releaseTab: () => Boolean(++released), ...over })
  return released
}

test('only a tab left open gives up its claim, when the watch ends', async () => {
  assert.equal(await releases({ movedOn: () => true }), 1)
  assert.equal(await releases({ movedOn: () => true, cleanUp: () => ({ settled: false, message: 'busy' }) }), 1)
  assert.equal(await releases({}), 0)
  assert.equal(await releases({ movedOn: () => true, ownsClaim: inTurn([true, true, true, false]), cleanUp: busyThenCleaned() }), 0)
})

test('a pull request reopened while a tab is left open ends the watch', async () => {
  let released = 0
  const { outcome, did } = await watch({
    movedOn: () => true,
    pull: inTurn([MERGED, OPEN]),
    cleanUp: () => ({ settled: false, message: 'busy' }),
    releaseTab: () => Boolean(++released)
  })
  assert.equal(outcome, 'left the tab open on another branch; the pull request was reopened')
  assert.equal(released, 1)
  assert.deepEqual(did, [])
})

test('a claim that could not be released is tried again, up to a limit', async () => {
  const later = await watch({ movedOn: () => true, releaseTab: inTurn([false, true]) })
  assert.equal(later.pauses, 3)
  const never = await watch({ movedOn: () => true, releaseTab: () => false })
  assert.equal(never.pauses, 6)
  assert.equal(never.outcome, 'left the tab open on another branch; cleaned; its review claim was not released')
})
