import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { isIdleReply, lastLineOf, markReviewTree, openFoldersOf, programIn, removeReviewTree, tabStateOf, watchReview, watchTimings } from './finish.mjs'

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

test('only a finished listing of open folders is trusted', () => {
  assert.equal(openFoldersOf(() => 'all'), 'all')
  assert.equal(openFoldersOf(failing({ status: 1, stdout: 'all' })), 'all')
  assert.equal(openFoldersOf(failing({ status: 1, stdout: '' })), null)
  assert.equal(openFoldersOf(failing({ status: null, code: 'ETIMEDOUT', stdout: 'part' })), null)
  assert.equal(openFoldersOf(failing({ status: 2, stdout: 'part' })), null)
})

test('a command reports its last line, or why it has none', async () => {
  const options = { cwd: tmpdir(), timeoutMs: DEADLINE_MS }
  assert.equal(await lastLineOf('sh', ['-c', 'echo one; echo two'], options), 'two')
  assert.equal(await lastLineOf('sh', ['-c', 'true'], options), 'sh said nothing')
  assert.match(await lastLineOf('no-such-command', [], options), /^no-such-command did not run: /)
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
    assert.equal(programIn(tree, `p1\nc${shell}\nfcwd\nn${tree}`), null, shell)
  }
  assert.equal(programIn(link, `p1\ncclaude\nfcwd\nn${tree}`), 'claude')
})

test('a reviewer waiting on a person is not idle', () => {
  assert.equal(isIdleReply({ ok: false, result: { wait: { satisfied: true } } }), false)
  assert.equal(isIdleReply({ ok: true, result: { wait: { satisfied: true } } }), true)
  assert.equal(isIdleReply({ ok: true, result: { wait: { satisfied: false, blockedReason: 'question' } } }), false)
  assert.equal(isIdleReply({ ok: true }), false)
  assert.equal(isIdleReply({ ok: false, error: { code: 'timeout' } }), false)
})

test('a program counts as in the worktree by its folder, a plain shell does not', t => {
  const { tree } = checkout(t)
  assert.equal(programIn(tree, `p1\ncfish\nfcwd\nn${tree}\np2\ncclaude\nfcwd\nn${tree}-2`), null)
  assert.equal(programIn(tree, `p1\ncfish\nfcwd\nn/\np2\ncclaude\nfcwd\nn${tree}`), 'claude')
  assert.equal(programIn(tree, `p2\ncnode\nfcwd\nn${tree}/src`), 'node')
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-finish-')))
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

const removal = ({ main, tree, head }, over = {}) =>
  removeReviewTree({
    tree,
    main,
    forge: 'github',
    number: '7',
    pr: { open: false, merged: true, branch: 'fix', head },
    git,
    openFolders: () => 'p1\ncfish\nfcwd\nn/',
    listAgents: () => ({ ok: true, result: { agents: [] } }),
    removeTree: () => ({ ok: git(['worktree', 'remove', tree], main) !== null }),
    ...over
  })

const remove = (made, over) => removal(made, over).message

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
  assert.match(remove({ ...made, head: tip }), /^removed .* and its branch$/)
})

test('rebuildable ignored folders do not keep a worktree', t => {
  const made = checkout(t)
  writeFileSync(join(made.main, '.git', 'info', 'exclude'), 'node_modules\n')
  mkdirSync(join(made.tree, 'node_modules'))
  writeFileSync(join(made.tree, 'node_modules', 'x'), '')
  assert.match(remove(made, { removeTree: () => ({ ok: git(['worktree', 'remove', '--force', made.tree], made.main) !== null }) }), /^removed/)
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
  'a program running in it': made => ({ openFolders: () => `p1\ncclaude\nfcwd\nn${made.tree}` }),
  'programs that cannot be listed': () => ({ openFolders: () => null }),
  'an agent chat': made => ({ listAgents: () => ({ ok: true, result: { agents: [{ kind: 'chat', worktreeId: `id::${made.tree}` }] } }) }),
  'agents that cannot be listed': () => ({ listAgents: () => ({ ok: false }) }),
  'a partial list of agents': () => ({ listAgents: () => ({ ok: true, result: { truncated: true, agents: [] } }) }),
  'a removal still under way': () => ({ removeTree: () => ({ ok: true }) }),
  'a removal Orca refuses': () => ({ removeTree: () => ({ ok: false, error: { message: 'busy' } }) })
}

const TRIED_AGAIN = new Set([
  'no known head',
  'an unknown merged commit',
  'a program running in it',
  'programs that cannot be listed',
  'an agent chat',
  'agents that cannot be listed',
  'a partial list of agents',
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
    writeFileSync(join(made.tree, name), '')
    assert.match(remove(made, { removeTree: () => ({ ok: git(['worktree', 'remove', '--force', made.tree], made.main) !== null }) }), /^removed/)
  })
}

test('a terminal agent here, or a chat elsewhere, does not keep a worktree', t => {
  const made = checkout(t)
  const agents = [{ kind: 'terminal', worktreeId: `id::${made.tree}` }, { kind: 'chat', worktreeId: `id::${made.tree}-2` }]
  assert.match(remove(made, { listAgents: () => ({ ok: true, result: { agents } }) }), /^removed/)
})

test('a branch Orca deletes with the worktree counts as gone', t => {
  const made = checkout(t)
  const removeTree = () => ({ ok: git(['worktree', 'remove', made.tree], made.main) !== null && git(['branch', '-D', 'fix'], made.main) !== null })
  assert.match(remove(made, { removeTree }), /and its branch$/)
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
    assert.match(remove({ ...made, head: tip }, { forge }), /^removed .* and its branch$/)
  })
}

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

const startWatched = (t, over = {}) => {
  const made = checkout(t)
  must(['remote', 'add', 'origin', 'https://github.com/acme/app.git'], made.main)
  const at = name => join(made.dir, name)
  const [bin, state, calls, merged, waiting] = ['bin', 'state', 'calls', 'merged', 'waiting'].map(at)
  mkdirSync(bin)
  const fake = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  const pr = pullState => JSON.stringify({ url: URL, state: pullState, headRefName: 'fix', headRefOid: made.head, isCrossRepository: false })
  fake('gh', `[ -e '${at('broken')}' ] && exit 1
if [ -e '${merged}' ]; then echo '${pr('MERGED')}'; else echo '${pr('OPEN')}'; fi`)
  fake('loop-review-prune', `echo "prune $*" >> '${calls}'; echo 'removed 0, kept 0, skipped 0'`)
  fake('orca', `echo "$*" >> '${calls}'
case "$1 $2" in
  'agent launch') echo '{"ok":true,"result":{"outcome":{"handle":"term_1"}}}' ;;
  'agent list') echo '{"ok":true,"result":{"agents":[]}}' ;;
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
    ORCA_TABS_WATCH: '',
    ORCA_TABS_WATCH_MS: String(DEADLINE_MS),
    ORCA_TABS_WATCH_POLL_MS: String(POLL_MS),
    ...over
  }
  const started = spawnSync(process.execPath, [join(import.meta.dirname, 'claude', 'start.mjs'), `--target=${URL}`], { cwd: made.tree, encoding: 'utf8', env })
  assert.equal(started.status, 0, started.stdout + started.stderr)
  const seen = () => readFileSync(calls, 'utf8')
  const times = text => seen().split(text).length - 1
  return { ...made, state, log: join(state, 'finished.log'), broken: at('broken'), merged, waiting, seen, times }
}

test('a started review closes its tab and removes its worktree by itself once merged', async t => {
  const { tree, main, log, merged, seen, times } = startWatched(t)
  await until(() => times('--for tui-idle') > 2)
  assert.doesNotMatch(seen(), /terminal close|worktree rm/)
  writeFileSync(merged, '')
  await until(() => existsSync(log))
  assert.equal(existsSync(tree), false)
  assert.equal(hasBranch(main), false)
  assert.match(seen(), /terminal close --terminal term_1 --json\n[^]*worktree rm --worktree path:\S+review-7 --json\nprune --pr https:/)
  assert.match(readFileSync(log, 'utf8'), /pull\/7 term_1: closed the tab; removed \S+review-7 and its branch; removed 0/)
})

test('a merged review that waits on a person keeps its tab', async t => {
  const { waiting, merged, log, seen, times } = startWatched(t)
  writeFileSync(waiting, '')
  await until(() => times('--for tui-idle') > 2)
  writeFileSync(merged, '')
  const before = times('--for tui-idle')
  await until(() => times('--for tui-idle') > before + 3)
  assert.doesNotMatch(seen(), /terminal close/)
  rmSync(waiting)
  await until(() => existsSync(log))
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

test('a pull request that cannot be read does not end the watcher', async t => {
  const { broken, merged, log, seen, times } = startWatched(t)
  await until(() => times('--for tui-idle') > 1)
  writeFileSync(broken, '')
  const before = times('--for tui-idle')
  await until(() => times('--for tui-idle') > before + 3)
  writeFileSync(merged, '')
  rmSync(broken)
  await until(() => existsSync(log))
  assert.match(seen(), /worktree rm/)
})

test('a worktree removed by hand is reported as gone', async t => {
  const { tree, main, merged, log, seen } = startWatched(t)
  must(['worktree', 'remove', tree], main)
  writeFileSync(merged, '')
  await until(() => existsSync(log))
  assert.match(readFileSync(log, 'utf8'), /review-7 was already gone; removed 0/)
  assert.doesNotMatch(seen(), /worktree rm/)
})

test('a review started with the watch off is not watched', async t => {
  const { seen } = startWatched(t, { ORCA_TABS_WATCH: 'off' })
  await sleep(POLL_MS * 10)
  assert.doesNotMatch(seen(), /terminal wait|terminal show/)
})

test('a program running in the worktree holds the removal until it ends', async t => {
  const { tree, merged, log, seen, times } = startWatched(t)
  const program = spawn('sleep', ['30'], { cwd: tree, stdio: 'ignore' })
  t.after(() => program.kill())
  writeFileSync(merged, '')
  await until(() => times('prune --pr') > 0)
  assert.doesNotMatch(seen(), /worktree rm/)
  assert.equal(existsSync(tree), true)
  program.kill()
  await until(() => existsSync(log))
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
