import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { removeReviewTree, tabStateOf, watchReview } from './finish.mjs'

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
    closeTab: () => Boolean(calls.push('close')),
    cleanUp: () => {
      calls.push('clean')
      return 'cleaned'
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
  const { did } = await watch({ closeTab: inTurn([false, true]) })
  assert.deepEqual(did, ['clean'])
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

const checkout = (t, name = 'review-7') => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-finish-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const main = join(dir, 'app')
  const tree = join(dir, name)
  mkdirSync(main)
  must(['init', '-q', '-b', 'master'], main)
  writeFileSync(join(main, 'file'), 'one')
  must(['add', 'file'], main)
  must(['commit', '-q', '-m', 'first'], main)
  must(['worktree', 'add', '-q', '-b', 'fix', tree], main)
  must(['commit', '-q', '--allow-empty', '-m', 'fix'], tree)
  return { dir, main, tree, head: must(['rev-parse', 'HEAD'], tree) }
}

const remove = ({ main, tree, head }, over = {}) =>
  removeReviewTree({
    tree,
    main,
    number: '7',
    handle: 'term_1',
    pr: { open: false, merged: true, branch: 'fix', head },
    git,
    listTabs: () => ({ ok: true, result: { terminals: [] } }),
    removeTree: () => ({ ok: git(['worktree', 'remove', tree], main) !== null }),
    ...over
  })

const hasBranch = main => git(['rev-parse', '-q', '--verify', 'refs/heads/fix'], main) !== null

test('a clean review worktree goes with its squash-merged branch', t => {
  const made = checkout(t)
  assert.equal(remove(made), `removed ${made.tree} and its branch`)
  assert.equal(existsSync(made.tree), false)
  assert.equal(hasBranch(made.main), false)
})

test('a review worktree behind the merged head is removed', t => {
  const made = checkout(t)
  must(['commit', '-q', '--allow-empty', '-m', 'later'], made.tree)
  const head = must(['rev-parse', 'HEAD'], made.tree)
  must(['reset', '-q', '--hard', 'HEAD~1'], made.tree)
  assert.match(remove({ ...made, head }), /^removed .* and its branch$/)
})

test('a worktree the review did not create is kept', t => {
  for (const name of ['fix-login', 'review-77', 'review-7-notes', 'my-review-7']) {
    const made = checkout(t, name)
    assert.match(remove(made), /which the review did not create/)
    assert.equal(existsSync(made.tree), true)
  }
})

test('the name Orca gives a second review worktree counts as created', t => {
  assert.match(remove(checkout(t, 'review-7-2')), /^removed/)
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
  'another agent in it': made => ({ listTabs: () => ({ ok: true, result: { terminals: [{ handle: 'term_2', worktreePath: made.tree, agentIdentity: 'claude' }] } }) }),
  'tabs that cannot be listed': () => ({ listTabs: () => ({ ok: false }) }),
  'a partial list of tabs': () => ({ listTabs: () => ({ ok: true, result: { truncated: true, terminals: [] } }) }),
  'a removal Orca refuses': () => ({ removeTree: () => ({ ok: false, error: { message: 'busy' } }) })
}

for (const [why, prepare] of Object.entries(KEPT)) {
  test(`a review worktree is kept: ${why}`, t => {
    const made = checkout(t)
    assert.match(remove(made, prepare(made)), /^kept /)
    assert.equal(existsSync(made.tree), true)
    assert.equal(hasBranch(made.main), true)
  })
}

test('its own tab, a plain shell and an agent elsewhere do not keep a review worktree', t => {
  const made = checkout(t)
  const terminals = [
    { handle: 'term_1', worktreePath: made.tree, agentIdentity: 'claude' },
    { handle: 'term_2', worktreePath: made.tree, agentIdentity: null },
    { handle: 'term_3', worktreePath: made.main, agentIdentity: 'claude' }
  ]
  assert.match(remove(made, { listTabs: () => ({ ok: true, result: { terminals } }) }), /^removed/)
})

test('a branch that moved during the removal is kept', t => {
  const made = checkout(t)
  const removeTree = () => {
    must(['commit', '-q', '--allow-empty', '-m', 'landed meanwhile'], made.tree)
    return { ok: git(['worktree', 'remove', made.tree], made.main) !== null }
  }
  assert.match(remove(made, { removeTree }), /kept its branch fix$/)
  assert.equal(hasBranch(made.main), true)
})

const POLL_MS = 50
const DEADLINE_MS = 20_000

const until = async condition => {
  const deadline = Date.now() + DEADLINE_MS
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'the watcher did not finish')
    await sleep(POLL_MS)
  }
}

test('a started review closes its tab and removes its worktree by itself once merged', async t => {
  const made = checkout(t)
  must(['remote', 'add', 'origin', 'https://github.com/acme/app.git'], made.main)
  const bin = join(made.dir, 'bin')
  const state = join(made.dir, 'state')
  const calls = join(made.dir, 'calls')
  const merged = join(made.dir, 'merged')
  mkdirSync(bin)
  const fake = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  const pr = pullState => JSON.stringify({ url: URL, state: pullState, headRefName: 'fix', headRefOid: made.head, isCrossRepository: false })
  fake('gh', `if [ -e '${merged}' ]; then echo '${pr('MERGED')}'; else echo '${pr('OPEN')}'; fi`)
  fake('loop-review-prune', `echo "prune $*" >> '${calls}'; echo 'removed 0, kept 0, skipped 0'`)
  fake('orca', `echo "$*" >> '${calls}'
case "$1 $2" in
  'agent launch') echo '{"ok":true,"result":{"outcome":{"handle":"term_1"}}}' ;;
  'terminal show') echo '{"ok":true,"result":{"terminal":{"connected":true}}}' ;;
  'terminal list') echo '{"ok":true,"result":{"terminals":[]}}' ;;
  'worktree rm') git -C '${made.main}' worktree remove '${made.tree}' && echo '{"ok":true}' ;;
  *) echo '{"ok":true}' ;;
esac`)
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    ORCA_WORKTREE_ID: '',
    ORCA_TERMINAL_HANDLE: '',
    ORCA_TABS_STATE_DIR: state,
    ORCA_TABS_WATCH: '',
    ORCA_TABS_WATCH_POLL_MS: String(POLL_MS)
  }
  const started = spawnSync(process.execPath, [join(import.meta.dirname, 'claude', 'start.mjs'), `--target=${URL}`], { cwd: made.tree, encoding: 'utf8', env })
  assert.equal(started.status, 0, started.stdout + started.stderr)
  const seen = () => readFileSync(calls, 'utf8')
  await until(() => seen().split('--for tui-idle').length > 3)
  assert.doesNotMatch(seen(), /terminal close|worktree rm/)
  writeFileSync(merged, '')
  const log = join(state, 'finished.log')
  await until(() => existsSync(log))
  assert.equal(existsSync(made.tree), false)
  assert.equal(hasBranch(made.main), false)
  assert.match(seen(), /terminal close --terminal term_1 --json\n[^]*worktree rm --worktree path:\S+review-7 --json\nprune --pr https:/)
  assert.match(readFileSync(log, 'utf8'), /pull\/7 term_1: closed the tab; removed \S+review-7 and its branch; removed 0/)
})
