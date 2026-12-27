import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createTreeArgs, launchArgs, pullRequestNumber } from './lib.mjs'
import { createTree, failureLine, isTerminalAlive, launchReview, openTrees, pullRequest, readOrca, startReview, syncBranch, mainTreeFor, orcaOr, withoutCaller } from './review.mjs'

const GITHUB = 'https://github.com/Kikobeats/dotfiles/pull/27'
const GITLAB = 'https://gitlab.com/microlink/api/-/merge_requests/2097'
const origin = 'git@github.com:Kikobeats/dotfiles.git'
const LAUNCHED = { ok: true, result: { outcome: { handle: 'term_1' } } }
const ORCA_OK = JSON.stringify(LAUNCHED)

const review = (over = {}) =>
  startReview({
    agent: 'claude',
    tree: '/repo',
    origin,
    pull: () => ({ url: GITHUB, open: true }),
    worktree: () => ({ ok: true }),
    trees: () => [],
    create: () => assert.fail('created'),
    launch: () => LAUNCHED,
    ...over
  })

const entry = agent => join(import.meta.dirname, agent, 'start.mjs')

const CALLER_TAB = 'term_caller'

const sandbox = t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-run-')))
  t.after(() => rmSync(dir, { recursive: true }))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  const fake = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  for (const name of ['gh', 'glab', 'orca', 'grok']) fake(name, `echo "unexpected ${name} $*" >&2; exit 9`)
  const git = (tree, ...args) => assert.equal(spawnSync('git', ['-C', tree, ...args]).status, 0, args.join(' '))
  const checkout = (name, remote, branch = 'master') => {
    const tree = join(dir, name)
    mkdirSync(tree)
    git(tree, 'init', '-q', '-b', branch)
    git(tree, 'remote', 'add', 'origin', remote)
    return tree
  }
  const runAs = (agent, cwd, target, caller = '') => {
    const args = [entry(agent), ...(target === undefined ? [] : [`--target=${target}`])]
    return spawnSync(process.execPath, args, {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        ORCA_WORKTREE_ID: caller,
        ORCA_TABS_STATE_DIR: join(dir, 'state'),
        ORCA_TERMINAL_HANDLE: CALLER_TAB,
        ORCA_TABS_WATCH: 'off',
        CLAUDE_CONFIG_DIR: join(dir, 'claude')
      }
    })
  }
  const run = (cwd, target) => runAs('claude', cwd, target)
  return { dir, fake, checkout, run, runAs }
}

test('a branch with no pull request stops with the reason on one line, on github and gitlab', t => {
  const { fake, checkout, run } = sandbox(t)
  fake('gh', `echo 'no pull requests found for branch "master"' >&2; exit 1`)
  fake('glab', `echo '{"error":{"message":"no open merge request available for master"}}'; printf '\\n   ERROR  \\n\\n  No open merge request\\n' >&2; exit 1`)
  const github = run(checkout('hub', origin))
  assert.equal(github.status, 1)
  assert.equal(github.stdout, 'review: cannot read the pull request: no pull requests found for branch "master"\n')
  assert.equal(github.stderr, '')
  const gitlab = run(checkout('lab', 'git@gitlab.com:microlink/api.git'))
  assert.equal(gitlab.status, 1)
  assert.equal(gitlab.stdout, 'review: cannot read the pull request: no open merge request available for master\n')
  assert.equal(gitlab.stderr, '')
})

const OPEN_PR = JSON.stringify({ url: GITHUB, state: 'OPEN', headRefName: 'fix-login', isCrossRepository: false })
const CLOSED_ORCA = JSON.stringify({ ok: false, error: { code: 'runtime_unavailable', message: 'Start the Orca app first.' } })

const oneLine = (result, line) => {
  assert.equal(result.stderr, '')
  assert.equal(result.stdout, `review: ${line}\n`)
  assert.equal(result.status, 1)
}

test('every orca failure stops with its reason on one line', t => {
  const { fake, checkout, run } = sandbox(t)
  const here = checkout('hub', origin, 'fix-login')
  fake('gh', `echo '${OPEN_PR}'`)
  const cases = [
    [`echo '${CLOSED_ORCA}'; exit 1`, 'cannot reach Orca: Start the Orca app first.'],
    ['echo "Orca is not running" >&2; exit 1', 'cannot reach Orca: Orca is not running'],
    ['echo Starting...; echo "Orca is not running" >&2; exit 1', 'cannot reach Orca: Orca is not running'],
    [`echo '{"ok":false,"error":{"code":"selector_not_found","message":"selector_not_found"}}'; exit 1`, `${here} is not open in Orca`],
    ['echo null', 'cannot reach Orca: unexpected reply from orca'],
    [`case "$1" in worktree) echo '${ORCA_OK}';; *) echo 'null';; esac`, 'orca cannot open the review tab: unexpected reply from orca'],
    [`case "$1" in worktree) echo '${ORCA_OK}';; *) printf '%s' '{"ok":false,"error":{"message":"first\\nsecond"}}';; esac`, 'orca cannot open the review tab: first second']
  ]
  for (const [body, line] of cases) {
    fake('orca', body)
    oneLine(run(here), line)
  }
})

test('a list orca cannot give, or cuts short, stops with one line before anything is read', t => {
  const { fake, checkout, run } = sandbox(t)
  const here = checkout('lab', 'git@gitlab.com:microlink/api.git')
  fake('orca', `echo '${CLOSED_ORCA}'; exit 1`)
  oneLine(run(here, GITHUB), 'cannot list Orca worktrees: Start the Orca app first.')
  fake('orca', `echo '{"ok":true,"result":{"worktrees":[],"truncated":true}}'`)
  oneLine(run(here, GITHUB), 'cannot list Orca worktrees: Orca returned only part of the list')
})

test('a pull request reply with no url or state stops with one line', t => {
  const { fake, checkout, run } = sandbox(t)
  const github = checkout('hub', origin)
  const gitlab = checkout('lab', 'git@gitlab.com:microlink/api.git')
  for (const reply of ['null', '{}', `{"url":"${GITHUB}"}`, '{"state":"OPEN"}']) {
    fake('gh', `echo '${reply}'`)
    oneLine(run(github), 'cannot read the pull request: unexpected reply from gh')
    fake('glab', `echo '${reply}'`)
    oneLine(run(gitlab), 'cannot read the pull request: unexpected reply from glab')
  }
})

test('a gitlab url of another repo is read inside its checkout, past a deleted one, from a list over 1 MB', t => {
  const { dir, fake, checkout, run } = sandbox(t)
  const here = checkout('hub', origin)
  const api = checkout('api', 'git@gitlab.com:microlink/api.git')
  const list = join(dir, 'list.json')
  const log = join(dir, 'calls')
  const local = { branch: 'refs/heads/master', isMainWorktree: true, isArchived: false, hostId: 'local' }
  const worktrees = [{ ...local, path: join(dir, 'deleted') }, { ...local, path: api, comment: 'x'.repeat(2 * 1024 * 1024) }]
  writeFileSync(list, JSON.stringify({ ok: true, result: { worktrees } }))
  const mr = { web_url: GITLAB, state: 'opened', source_branch: 'master', source_project_id: 1, target_project_id: 1 }
  fake('glab', `echo "glab in $PWD" >> '${log}'; echo '${JSON.stringify(mr)}'`)
  fake('orca', `echo "orca $*" >> '${log}'; case "$1 $2" in "worktree list") cat '${list}';; *) echo '${ORCA_OK}';; esac`)
  const result = run(here, GITLAB)
  assert.equal(result.stderr, '')
  assert.equal(result.stdout, `Started /microlink-loop-review ${GITLAB} in a claude tab in Orca, in ${api}.\n`)
  const calls = readFileSync(log, 'utf8')
  assert.ok(calls.includes(`glab in ${api}\n`))
  assert.ok(calls.includes('orca worktree list --limit 10000 --json\n'))
})

for (const [agent, orcaAgent] of [['claude', 'claude'], ['gemini', 'antigravity'], ['grok', 'grok']]) test(`a url of another repo is reviewed by ${agent} in the checkout of its branch`, t => {
  const { dir, fake, checkout, runAs } = sandbox(t)
  const here = checkout('api', 'git@gitlab.com:microlink/api.git')
  const main = checkout('dotfiles', origin)
  const feature = checkout('feature', 'https://github.com/kikobeats/dotfiles')
  const log = join(dir, 'calls')
  const list = join(dir, 'list.json')
  const tree = (path, branch, isMainWorktree) => ({ path, branch: `refs/heads/${branch}`, isMainWorktree, isArchived: false, hostId: 'local' })
  writeFileSync(list, JSON.stringify({
    ok: true,
    result: { worktrees: [tree(here, 'master', true), tree(main, 'master', true), tree(feature, 'fix-login', false)] }
  }))
  fake('gh', `echo "gh in $PWD" >> '${log}'; echo '${JSON.stringify({ url: GITHUB, state: 'OPEN', headRefName: 'fix-login', isCrossRepository: false })}'`)
  fake('orca', `echo "orca $*" >> '${log}'; case "$1 $2" in "worktree list") cat '${list}';; *) echo '${ORCA_OK}';; esac`)
  fake('grok', `echo "grok $*" >> '${log}'`)
  const result = runAs(agent, here, `${GITHUB}/files`)
  assert.equal(result.stderr, '')
  assert.equal(result.stdout, `Started /microlink-loop-review ${GITHUB} in a ${agent} tab in Orca, in ${feature}.\n`)
  const calls = readFileSync(log, 'utf8')
  assert.match(calls, new RegExp(`gh in ${main}\\n`))
  assert.match(calls, new RegExp(`orca agent launch --agent ${orcaAgent} --worktree path:${feature} `))
  assert.match(calls, /orca terminal rename --terminal term_1 --title rev: dotfiles#27 --json\n/)
  assert.doesNotMatch(calls, /orca worktree set /)
  const trust = `grok --trust --cwd ${feature} models\n`
  if (agent === 'grok') assert.ok(calls.indexOf(trust) !== -1 && calls.indexOf(trust) < calls.indexOf('orca agent launch'), calls)
  else assert.doesNotMatch(calls, /^grok /m)
})

test('a grok review that cannot trust its folder stops before launching', t => {
  const { dir, fake, checkout, runAs } = sandbox(t)
  const here = checkout('dotfiles', origin)
  const log = join(dir, 'calls')
  fake('gh', `echo '${JSON.stringify({ url: GITHUB, state: 'OPEN', headRefName: 'master', isCrossRepository: false })}'`)
  fake('orca', `echo "orca $*" >> '${log}'; echo '${ORCA_OK}'`)
  fake('grok', 'echo "not signed in" >&2; exit 1')
  const result = runAs('grok', here, GITHUB)
  assert.equal(result.status, 1)
  assert.equal(result.stdout, `review: grok cannot trust ${here}: not signed in\n`)
  assert.doesNotMatch(readFileSync(log, 'utf8'), /agent launch/)
})

test('each entry runs from its own path, outside any checkout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-entry-'))
  for (const file of ['claude', 'gemini', 'grok'].map(entry)) {
    const result = spawnSync(process.execPath, [file], {
      encoding: 'utf8',
      cwd: dir,
      env: { ...process.env, GIT_CEILING_DIRECTORIES: dir }
    })
    assert.notEqual(result.status, 0, file)
    assert.match(result.stdout, /^review: not in a git checkout/, file)
  }
  rmSync(dir, { recursive: true })
})

test('a target with shell characters reaches gh as typed', t => {
  const { dir, fake, checkout, runAs } = sandbox(t)
  const seen = join(dir, 'gh-args')
  fake('gh', `printf '%s\\n' "$@" > '${seen}'; echo 'no pull request' >&2; exit 1`)
  const target = `${GITHUB}?x=1&y=$(id)`
  for (const agent of ['claude', 'gemini', 'grok']) {
    oneLine(runAs(agent, checkout(agent, origin), target), 'cannot read the pull request: no pull request')
    assert.equal(readFileSync(seen, 'utf8').split('\n')[2], target)
  }
})

test('the pull request of this checkout is opened in Orca', () => {
  const calls = []
  const result = review({
    pull: spec => {
      calls.push(spec)
      return { url: GITHUB, open: true }
    }
  })
  assert.equal(result.ok, true)
  assert.equal(result.message, `Started /microlink-loop-review ${GITHUB} in a claude tab in Orca, in /repo.`)
  assert.deepEqual(calls[0], { forge: 'github', target: null, tree: '/repo' })
})

test('a number is passed through, and a gitlab checkout uses glab', () => {
  const calls = []
  review({
    target: '2097',
    origin: 'git@gitlab.com:microlink/api.git',
    pull: spec => {
      calls.push(spec)
      return { url: GITLAB, open: true }
    }
  })
  assert.deepEqual(calls[0], { forge: 'gitlab', target: '2097', tree: '/repo' })
})

test('a url of another forge that this checkout has as a remote uses that forge', () => {
  const calls = []
  const result = review({
    target: GITLAB,
    origin: 'git@github.com:someone/fork.git',
    remotes: ['git@gitlab.com:microlink/api.git'],
    pull: spec => {
      calls.push(spec)
      return { url: GITLAB, open: true }
    }
  })
  assert.equal(result.ok, true)
  assert.equal(calls[0].forge, 'gitlab')
})

const MAIN = { path: '/main', branch: 'refs/heads/master', isMainWorktree: true }
const OTHER = { path: '/other', branch: 'refs/heads/other', isMainWorktree: false }
const FEATURE = { path: '/feature', branch: 'refs/heads/fix-login', isMainWorktree: false }

const NOT_OPEN = { ok: false, error: { code: 'selector_not_found' } }

const reviewElsewhere = (trees, branch, over = {}) => {
  const seen = { repos: [] }
  const result = review({
    target: GITLAB,
    trees: repo => {
      seen.repos.push(repo)
      return trees
    },
    pull: spec => {
      seen.pull = spec
      return { url: GITLAB, open: true, branch }
    },
    worktree: tree => {
      seen.worktree = tree
      return over.worktree ?? { ok: true }
    },
    create: spec => {
      seen.create = spec
      return over.create ?? { ok: true, path: '/review-2097' }
    },
    launch: spec => {
      seen.launch = spec
      return { ok: true }
    }
  })
  return { result, seen }
}

test('a url of another repo is reviewed in the tree on its branch, or one created for it', () => {
  const { seen } = reviewElsewhere([OTHER, MAIN, FEATURE], 'fix-login')
  assert.deepEqual(seen.repos, ['gitlab.com/microlink/api'])
  assert.deepEqual(seen.pull, { forge: 'gitlab', target: GITLAB, tree: '/other' })
  assert.deepEqual(seen.launch, { agent: 'claude', url: GITLAB, tree: '/feature' })
  assert.equal(seen.worktree, '/feature')
  assert.equal(reviewElsewhere([MAIN, FEATURE], 'fix-login', { worktree: NOT_OPEN }).result.message, '/feature is not open in Orca')
  const created = reviewElsewhere([OTHER, MAIN], 'fix-login')
  assert.deepEqual(created.seen.create, { forge: 'gitlab', url: GITLAB, branch: 'fix-login', remote: 'origin', tree: '/other' })
  assert.equal(created.seen.launch.tree, '/review-2097')
})

test('a pull request with no branch of this repo is reviewed in the main tree, then any', () => {
  assert.equal(reviewElsewhere([OTHER, MAIN, FEATURE], null).seen.launch.tree, '/main')
  assert.equal(reviewElsewhere([OTHER], null).seen.launch.tree, '/other')
})

test('a pull request without a branch of this repo matches no tree by name', () => {
  for (const branch of [null, undefined]) {
    const named = { path: '/named', branch: `refs/heads/${branch}`, isMainWorktree: false }
    assert.equal(reviewElsewhere([named, MAIN], branch).seen.launch.tree, '/main')
  }
})

test('a url of another repo that Orca has no checkout of is refused before it is read', () => {
  for (const target of [GITLAB, `${GITLAB}/diffs`, 'https://github.com/other/repo/pull/27?diff=1']) {
    const result = review({ target, pull: () => assert.fail('read'), launch: () => assert.fail('launched') })
    assert.equal(result.ok, false)
    assert.match(result.message, /belongs to (gitlab.com\/microlink\/api|github.com\/other\/repo), which is not open in Orca$/)
  }
})

test('a url of this checkout with no branch, or on its branch, never looks for another one', () => {
  assert.match(review({ target: GITHUB, trees: () => assert.fail('looked') }).message, /in \/repo\.$/)
  const onIt = review({ target: GITHUB, currentBranch: 'fix-login', pull: () => ({ url: GITHUB, open: true, branch: 'fix-login' }), trees: () => assert.fail('looked') })
  assert.match(onIt.message, /in \/repo\.$/)
})

test('a pull request of this checkout on another branch is reviewed in the tree on its branch, or one created for it', () => {
  const pull = () => ({ url: GITHUB, open: true, branch: 'fix-login' })
  const repos = []
  const found = review({
    currentBranch: 'master',
    pull,
    trees: repo => {
      repos.push(repo)
      return [MAIN, FEATURE]
    }
  })
  assert.deepEqual(repos, ['github.com/kikobeats/dotfiles'])
  assert.match(found.message, /in \/feature\.$/)
  const asked = []
  const created = review({
    currentBranch: 'master',
    pull,
    trees: () => [MAIN],
    create: spec => {
      asked.push(spec)
      return { ok: true, path: '/review-27' }
    }
  })
  assert.deepEqual(asked, [{ forge: 'github', url: GITHUB, branch: 'fix-login', remote: 'origin', tree: '/repo' }])
  const viaUpstream = []
  review({
    target: GITLAB,
    origin: 'git@github.com:someone/fork.git',
    remotes: ['git@gitlab.com:microlink/api.git'],
    remoteOf: repo => (repo === 'gitlab.com/microlink/api' ? 'upstream' : 'origin'),
    currentBranch: 'master',
    pull: () => ({ url: GITLAB, open: true, branch: 'fix-login' }),
    create: spec => {
      viaUpstream.push(spec.remote)
      return { ok: true, path: '/review-2097' }
    }
  })
  assert.deepEqual(viaUpstream, ['upstream'])
  const byNumber = []
  review({
    target: '2097',
    origin: 'git@github.com:someone/fork.git',
    remotes: ['git@gitlab.com:microlink/api.git'],
    remoteOf: repo => (repo === 'gitlab.com/microlink/api' ? 'upstream' : 'origin'),
    currentBranch: 'master',
    pull: () => ({ url: GITLAB, open: true, branch: 'fix-login' }),
    trees: repo => (byNumber.push(repo), []),
    create: spec => (byNumber.push(spec.remote), { ok: true, path: '/review-2097' })
  })
  assert.deepEqual(byNumber, ['gitlab.com/microlink/api', 'upstream'])
  const renamed = review({
    target: '2097',
    origin: 'git@gitlab.com:microlink/old-api.git',
    currentBranch: 'master',
    pull: () => ({ url: GITLAB, open: true, branch: 'fix-login' }),
    trees: () => assert.fail('searched'),
    create: () => assert.fail('created'),
    launch: () => assert.fail('launched')
  })
  assert.deepEqual(renamed, {
    ok: false,
    message: `${GITLAB} is in gitlab.com/microlink/api, which no remote of the checkout is (gitlab.com/microlink/old-api): add it as a remote, or fix the one that moved with git remote set-url`
  })
  const forkOfOther = review({ target: '2097', origin: 'git@gitlab.com:microlink/old-api.git', pull: () => ({ url: GITLAB, open: true, branch: null }) })
  assert.equal(forkOfOther.ok, true)
  const held = review({
    currentBranch: 'master',
    pull,
    trees: () => [MAIN],
    heldBy: (branch, cwd) => (branch === 'fix-login' && cwd === '/repo' ? '/sibling' : null),
    worktree: path => (path === '/sibling' || path === '/repo' ? { ok: true } : NOT_OPEN)
  })
  assert.match(held.message, /in \/sibling\.$/)
  const asked2 = []
  review({
    currentBranch: 'master',
    pull,
    heldBy: () => '/stale',
    worktree: path => (path === '/stale' ? NOT_OPEN : { ok: true }),
    create: spec => (asked2.push(spec.branch), { ok: true, path: '/review-27' })
  })
  assert.deepEqual(asked2, ['fix-login'])
  assert.match(created.message, /in \/review-27\.$/)
  const refused = review({
    currentBranch: 'master',
    pull,
    create: () => ({ ok: false, message: 'fix-login has local commits that origin does not, push or drop them first' }),
    launch: () => assert.fail('launched')
  })
  assert.deepEqual(refused, { ok: false, message: 'fix-login has local commits that origin does not, push or drop them first' })
})

const fakeGit = answers => {
  const calls = []
  const git = (args, cwd) => {
    calls.push([cwd, ...args])
    const key = args.join(' ')
    const hit = Object.keys(answers).find(prefix => key.startsWith(prefix))
    return hit === undefined ? '' : answers[hit]
  }
  return { git, calls }
}

test('a branch is fetched even after a force push, moved up to its remote, and never moved back', () => {
  const sync = (answers, remote = 'origin') => {
    const { git, calls } = fakeGit(answers)
    const result = syncBranch({ branch: 'fix', remote, tree: '/repo', git })
    return { result, calls, moved: calls.some(call => call[1] === 'fetch' && call[4] === 'refs/heads/fix:refs/heads/fix') }
  }
  const fetched = sync({ 'rev-parse refs/remotes': 'b', 'rev-parse -q': 'b' }, 'upstream').calls.find(call => call[1] === 'fetch')
  assert.deepEqual(fetched, ['/repo', 'fetch', '-q', 'upstream', '+refs/heads/fix:refs/remotes/upstream/fix'])
  assert.deepEqual(sync({ fetch: null }).result, { ok: false, message: 'cannot fetch fix from origin' })
  const held = 'worktree /repo\nHEAD a\nbranch refs/heads/master\n\nworktree /stale\nHEAD b\nbranch refs/heads/fix\n'
  assert.deepEqual(sync({ 'worktree list': held }), {
    result: { ok: false, message: 'fix is checked out in /stale, which is not an open Orca worktree: remove that worktree or open it in Orca' },
    calls: [['/repo', 'worktree', 'list', '--porcelain']],
    moved: false
  })
  assert.equal(sync({ 'worktree list': 'worktree /repo\nbranch refs/heads/fix-2\n', 'rev-parse refs/remotes': 'b', 'rev-parse -q': 'b' }).result.ok, true)
  assert.equal(sync({ 'rev-parse refs/remotes': 'b', 'rev-parse -q': null }).moved, false)
  assert.equal(sync({ 'rev-parse refs/remotes': 'b', 'rev-parse -q': 'b' }).moved, false)
  const behind = sync({ 'rev-parse refs/remotes': 'b', 'rev-parse -q': 'a' })
  assert.deepEqual(behind.result, { ok: true, tip: 'b' })
  assert.deepEqual(behind.calls.at(-1), ['/repo', 'fetch', '-q', 'origin', 'refs/heads/fix:refs/heads/fix'])
  const ahead = sync({ 'rev-parse refs/remotes': 'b', 'rev-parse -q': 'a', 'for-each-ref': 'a refs/heads/fix', 'merge-base': null })
  assert.equal(ahead.moved, false)
  assert.equal(ahead.result.message, 'local fix has commits origin does not (unpushed work, or a copy from before a force push): push it, or delete it with git branch -D fix')
  assert.equal(sync({ 'rev-parse refs/remotes': 'b', 'rev-parse -q': 'a', 'fetch -q origin refs/heads/fix:refs/heads/fix': null }).result.message, 'cannot move local fix up to origin: it changed or was checked out meanwhile')
  assert.deepEqual(sync({ 'worktree list': null }).result, { ok: false, message: 'cannot list the worktrees of /repo' })
})

test('a worktree is created from the main tree on the branch, linked to its pull request, and tracks its remote', () => {
  const porcelain = 'worktree /repo\nHEAD a\nbranch refs/heads/master\n\nworktree /repo/sub\nHEAD a\ndetached\n'
  const { git, calls } = fakeGit({ 'worktree list': porcelain, 'rev-parse refs/remotes': 'b', 'rev-parse -q': 'b', 'for-each-ref': 'refs/heads/master\nrefs/heads/fix-2' })
  const asked = []
  const marked = []
  const worktree = { path: '/trees/review-2097', branch: 'refs/heads/fix' }
  const result = createTree({
    forge: 'gitlab',
    url: GITLAB,
    branch: 'fix',
    remote: 'upstream',
    tree: '/repo/sub',
    git,
    mark: ({ tree }) => marked.push(tree),
    orcaCall: args => {
      asked.push(args)
      return { ok: true, result: { worktree } }
    }
  })
  assert.deepEqual(result, { ok: true, path: '/trees/review-2097', created: true })
  assert.deepEqual(marked, ['/trees/review-2097'])
  assert.deepEqual(asked, [createTreeArgs({ repoRoot: '/repo', branch: 'fix', remote: 'upstream', forge: 'gitlab', number: '2097' })])
  assert.deepEqual(calls.slice(-2), [
    ['/trees/review-2097', 'config', 'branch.fix.remote', 'upstream'],
    ['/trees/review-2097', 'config', 'branch.fix.merge', 'refs/heads/fix']
  ])
  const untracked = fakeGit({ 'worktree list': porcelain, 'rev-parse refs/remotes': 'b', 'rev-parse -q': 'b', 'for-each-ref': '', config: null })
  assert.equal(createTree({ forge: 'gitlab', url: GITLAB, branch: 'fix', tree: '/repo', git: untracked.git, orcaCall: () => ({ ok: true, result: { worktree } }) }).message,
    '/trees/review-2097 is on fix but cannot track origin/fix')
  const unlisted = fakeGit({ 'worktree list': porcelain, 'rev-parse refs/remotes': 'b', 'rev-parse -q': 'b', 'for-each-ref': null })
  assert.equal(createTree({ forge: 'gitlab', url: GITLAB, branch: 'fix', tree: '/repo', git: unlisted.git, orcaCall: () => assert.fail('created') }).message,
    'cannot list the local branches of /repo')
  const create = (reply, rm = { ok: true }) => {
    const orcaCalls = []
    const out = createTree({ forge: 'github', url: GITHUB, branch: 'fix', tree: '/repo', git, orcaCall: args => (orcaCalls.push(args), args[1] === 'create' ? reply : rm) })
    return { message: out.message, removed: orcaCalls.find(args => args[1] === 'rm') }
  }
  assert.equal(create({ ok: false, error: { message: 'already checked out' } }).message, 'cannot create a worktree for fix: already checked out')
  assert.equal(create({ ok: true, result: {} }).message, 'Orca created a worktree for fix but did not say where')
  const kept = create({ ok: true, result: { worktree: { path: '/t', branch: 'refs/heads/fix-2' } } })
  assert.equal(kept.message, 'Orca put the worktree for fix on refs/heads/fix-2 instead, it was removed')
  assert.deepEqual(kept.removed, ['worktree', 'rm', '--worktree', 'path:/t', '--json'])
  const fresh = create({ ok: true, result: { worktree: { path: '/t', branch: 'refs/heads/fix-3' } } })
  assert.deepEqual(fresh.removed, ['worktree', 'rm', '--worktree', 'path:/t', '--delete-branch', '--json'])
  const stuck = create({ ok: true, result: { worktree: { path: '/t', branch: 'refs/heads/fix-3' } } }, { ok: false, error: { message: 'busy' } })
  assert.equal(stuck.message, 'Orca put the worktree for fix on refs/heads/fix-3 instead, remove it by hand: busy')
})

test('the worktree is named and linked by the pull request number', () => {
  assert.equal(pullRequestNumber(`${GITLAB}/diffs`), '2097')
  assert.equal(pullRequestNumber(GITHUB), '27')
  assert.deepEqual(createTreeArgs({ repoRoot: '/repo', branch: 'fix', forge: 'github', number: '27' }), [
    'worktree', 'create', '--repo', 'path:/repo', '--name', 'review-27', '--no-parent',
    '--base-branch', 'origin/fix', '--branch', 'fix', '--pr', '27', '--setup', 'skip', '--json'
  ])
})

test('open trees are the local, unarchived ones with files whose origin is the repo', () => {
  const local = { hostId: 'local', isArchived: false }
  const origins = { '/a': origin, '/b': 'https://github.com/KIKOBEATS/dotfiles.git', '/c': 'git@gitlab.com:microlink/api.git', '/gone': null, '/old': origin, '/far': origin, '/bare': origin }
  const worktrees = [
    { ...local, path: '/a' },
    { ...local, path: '/b' },
    { ...local, path: '/c' },
    { ...local, path: '/gone' },
    { ...local, path: '/old', isArchived: true },
    { ...local, path: '/far', hostId: 'ssh-1' },
    { ...local, path: '/bare', isMainWorktree: true, isBare: true }
  ]
  const found = openTrees({ repo: 'github.com/kikobeats/dotfiles', list: () => ({ ok: true, result: { worktrees } }), originOf: path => origins[path] })
  assert.deepEqual(found.map(tree => tree.path), ['/a', '/b'])
  assert.throws(() => openTrees({ repo: 'x', list: () => ({ ok: false, error: { message: 'runtime down' } }), originOf: () => null }), /runtime down/)
})

test('a url is accepted from any remote of the checkout', () => {
  const upstream = review({ target: GITHUB, origin: 'git@github.com:someone/fork.git', remotes: [origin] })
  assert.equal(upstream.ok, true)
})

test('a closed pull request, a tree Orca does not know, and a failed launch stop', () => {
  assert.match(review({ pull: () => ({ url: GITHUB, open: false }) }).message, /is not open/)
  assert.match(review({ worktree: () => NOT_OPEN }).message, /not open in Orca/)
  assert.match(review({ launch: () => ({ ok: false, error: { message: 'selector_not_found' } }) }).message, /selector_not_found/)
  assert.match(review({ launch: () => ({ ok: false }) }).message, /unknown error/)
})

test('an origin that is neither GitHub nor GitLab is refused', () => {
  assert.match(review({ origin: 'git@bitbucket.org:x/y.git' }).message, /neither GitHub nor GitLab/)
  assert.match(review({ origin: null, remotes: [] }).message, /neither GitHub nor GitLab/)
  const target = 'https://ghe.corp.com/x/y/pull/1'
  assert.equal(review({ target, trees: () => [MAIN] }).message, 'ghe.corp.com/x/y is neither GitHub nor GitLab')
})

test('a command failure reports its first line of stderr', () => {
  assert.equal(failureLine({ stderr: 'no such ref\nmore' }), 'no such ref')
  assert.equal(failureLine({ message: 'down' }), 'down')
  assert.equal(failureLine('down'), 'down')
  assert.equal(failureLine({ stdout: '{"error":{"message":"404 Not Found"}}', stderr: '\n   ERROR  \n' }), '404 Not Found')
  assert.equal(failureLine({ stdout: 'not json', stderr: 'down' }), 'down')
  assert.equal(failureLine({ stdout: '{"ok":false}', stderr: 'down' }), 'down')
  assert.equal(failureLine({ stdout: 'null', stderr: 'down' }), 'down')
  assert.equal(failureLine({ stdout: '{"error":{"message":{}}}', stderr: 'down' }), 'down')
  assert.equal(failureLine({ stderr: '\n   ERROR  \n\n  Unknown flag.  \n' }), 'Unknown flag.')
  assert.equal(failureLine({ stderr: '\n', message: 'Command failed: gh' }), 'Command failed: gh')
  assert.equal(failureLine({ code: 'ETIMEDOUT', stderr: 'notice', message: 'spawnSync gh ETIMEDOUT' }), 'spawnSync gh ETIMEDOUT')
})

test('github and gitlab report their own open state', () => {
  const calls = []
  const runCommand = (cmd, args) => {
    calls.push([cmd, ...args])
    if (cmd === 'gh') return JSON.stringify({ url: GITHUB, state: 'OPEN', headRefName: 'fix-login', isCrossRepository: false })
    return JSON.stringify({ web_url: GITLAB, state: 'opened', source_branch: 'fix-api', source_project_id: 1, target_project_id: 1 })
  }
  const github = pullRequest({ forge: 'github', target: GITHUB, tree: '/repo', runCommand })
  assert.equal(github.open, true)
  assert.equal(github.url, GITHUB)
  assert.deepEqual(calls[0], ['gh', 'pr', 'view', GITHUB, '--json', 'url,state,headRefName,headRefOid,isCrossRepository'])
  assert.equal(github.branch, 'fix-login')
  const gitlab = pullRequest({ forge: 'gitlab', target: null, tree: '/repo', runCommand })
  assert.equal(gitlab.open, true)
  assert.equal(gitlab.url, GITLAB)
  assert.equal(gitlab.branch, 'fix-api')
  assert.deepEqual(calls[1], ['glab', 'mr', 'view', '--output', 'json'])
  assert.equal(pullRequest({ forge: 'github', target: null, tree: '/repo', runCommand: () => JSON.stringify({ url: GITHUB, state: 'CLOSED' }) }).open, false)
  assert.equal(pullRequest({ forge: 'gitlab', target: null, tree: '/repo', runCommand: () => JSON.stringify({ web_url: GITLAB, state: 'merged' }) }).open, false)
})

test('github and gitlab report a merge and its head apart from a close', () => {
  const read = (forge, reply) => {
    const { open, merged, head } = pullRequest({ forge, target: null, tree: '/repo', runCommand: () => JSON.stringify(reply) })
    return { open, merged, head }
  }
  const github = state => read('github', { url: GITHUB, state, headRefOid: 'abc' })
  const gitlab = state => read('gitlab', { web_url: GITLAB, state, sha: 'abc' })
  assert.deepEqual(github('MERGED'), { open: false, merged: true, head: 'abc' })
  assert.deepEqual(github('CLOSED'), { open: false, merged: false, head: 'abc' })
  assert.deepEqual(gitlab('merged'), { open: false, merged: true, head: 'abc' })
  assert.deepEqual(gitlab('closed'), { open: false, merged: false, head: 'abc' })
  assert.deepEqual(gitlab('locked'), { open: false, merged: false, head: 'abc' })
  const merging = state => pullRequest({ forge: 'gitlab', target: null, tree: '/repo', runCommand: () => JSON.stringify({ web_url: GITLAB, state }) }).merging
  assert.equal(merging('locked'), true)
  assert.equal(merging('closed'), false)
})

test('a review is watched once its claim is recorded, and not when it failed to start', () => {
  const watched = []
  const watch = spec => watched.push(spec)
  const claim = () => ({ ok: true, path: '/claim', token: 't' })
  assert.equal(review({ claim, watch }).ok, true)
  assert.deepEqual(watched, [{ url: GITHUB, handle: 'term_1', tree: '/repo', claim: { ok: true, path: '/claim', token: 't' } }])
  assert.equal(review({ claim, watch, launch: () => ({ ok: false }) }).ok, false)
  assert.equal(review({ claim, watch, record: () => false, pause: () => {} }).ok, false)
  assert.equal(review({ claim, watch, launch: () => ({ ok: true, result: {} }) }).ok, true)
  assert.equal(watched.length, 1)
})

test('the branch of a fork is not a branch of this repo', () => {
  const read = (forge, reply) => pullRequest({ forge, target: null, tree: '/repo', runCommand: () => JSON.stringify(reply) }).branch
  assert.equal(read('github', { url: GITHUB, state: 'OPEN', headRefName: 'master', isCrossRepository: true }), null)
  assert.equal(read('gitlab', { web_url: GITLAB, state: 'opened', source_branch: 'master', source_project_id: 2, target_project_id: 1 }), null)
})

test('an orca failure that still printed json is that json', () => {
  const error = Object.assign(new Error('exit 1'), { stdout: JSON.stringify({ ok: false }) })
  assert.deepEqual(
    readOrca(() => {
      throw error
    }, ['worktree']),
    { ok: false }
  )
  assert.deepEqual(readOrca(() => JSON.stringify({ ok: true }), launchArgs({ agent: 'claude', url: GITHUB, tree: '/repo' })).ok, true)
  assert.throws(() => readOrca(() => {
    throw new Error('down')
  }, []))
})

test('a review of a branch no tree has gets its own worktree, on origin, after a stale local copy is moved up', t => {
  const { dir, fake, run } = sandbox(t)
  const sh = (cwd, ...args) => {
    const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`)
    return result.stdout.trim()
  }
  const repo = join(dir, 'repo')
  const remote = join(repo, 'github.com', 'Kikobeats', 'dotfiles.git')
  const seed = join(dir, 'seed')
  sh(dir, 'init', '-q', '-b', 'master', repo)
  writeFileSync(join(repo, '.git', 'info', 'exclude'), 'github.com/\n')
  sh(dir, 'init', '-q', '--bare', '-b', 'master', remote)
  sh(dir, 'clone', '-q', remote, seed)
  sh(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base')
  sh(seed, 'push', '-q', 'origin', 'HEAD:master', 'HEAD:fix')
  sh(repo, 'remote', 'add', 'origin', 'github.com/Kikobeats/dotfiles.git')
  sh(repo, 'fetch', '-q', 'origin')
  sh(repo, 'switch', '-q', 'master')
  sh(repo, 'branch', '-q', 'fix', 'origin/fix')
  sh(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'review fix')
  sh(seed, 'push', '-q', 'origin', 'HEAD:fix')
  const tip = sh(seed, 'rev-parse', 'HEAD')
  const log = join(dir, 'calls')
  const list = JSON.stringify({ ok: true, result: { worktrees: [{ path: repo, branch: 'refs/heads/master', isMainWorktree: true, isArchived: false, hostId: 'local' }] } })
  const made = join(dir, 'trees', 'review-27')
  fake('gh', `echo '${JSON.stringify({ url: GITHUB, state: 'OPEN', headRefName: 'fix', isCrossRepository: false })}'`)
  fake('orca', [
    `echo "orca $*" >> '${log}'`,
    'case "$1 $2" in',
    `"worktree list") echo '${list}';;`,
    `"worktree create") git -C '${repo}' worktree add -q '${made}' fix && echo '{"ok":true,"result":{"worktree":{"path":"${made}","branch":"refs/heads/fix"}}}';;`,
    `"terminal list") echo '{"ok":true,"result":{"truncated":false,"terminals":[{"handle":"term_shell","lastOutputAt":null}]}}';;`,
    `"worktree show") case "$4" in *stale) echo '{"ok":false,"error":{"code":"selector_not_found"}}'; exit 1;; *) echo '${ORCA_OK}';; esac;;`,
    `*) echo '${ORCA_OK}';;`,
    'esac'
  ].join('\n'))
  const result = run(repo, GITHUB)
  assert.equal(result.stderr, '')
  assert.equal(result.stdout, `Started /microlink-loop-review ${GITHUB} in a claude tab in Orca, in ${made}.\n`)
  assert.equal(sh(made, 'rev-parse', 'HEAD'), tip)
  assert.equal(sh(made, 'rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/fix')
  const calls = readFileSync(log, 'utf8')
  assert.match(calls, /orca worktree create --repo path:\S+\/repo --name review-27 --no-parent --base-branch origin\/fix --branch fix --pr 27 --setup skip --json\n/)
  assert.match(calls, new RegExp(`orca agent launch --agent claude --worktree path:${made} `))
  assert.match(calls, /orca terminal rename --terminal term_1 --title rev: dotfiles#27 --json\n/)
  assert.equal(calls.split(`orca terminal list --worktree path:${made} --json\n`).length - 1, 2, calls)
  assert.match(calls, /orca terminal close --terminal term_shell --json\n/)
  assert.ok(calls.indexOf('orca terminal close') > calls.indexOf('orca agent launch'), calls)
  assert.match(calls, new RegExp(`orca worktree set --worktree path:${made} --display-name rev: dotfiles#27 --json\n`))

  sh(made, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'unpushed')
  sh(repo, 'worktree', 'remove', '--force', made)
  writeFileSync(log, '')
  oneLine(run(repo, GITHUB), 'local fix has commits origin does not (unpushed work, or a copy from before a force push): push it, or delete it with git branch -D fix')
  assert.doesNotMatch(readFileSync(log, 'utf8'), /worktree create|agent launch/)

  sh(repo, 'branch', '-q', '-D', 'fix')
  sh(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--amend', '--allow-empty', '-m', 'rebased fix')
  sh(seed, 'push', '-q', '-f', 'origin', 'HEAD:fix')
  const rebased = sh(seed, 'rev-parse', 'HEAD')
  const again = run(repo, GITHUB)
  assert.equal(again.stdout, `Started /microlink-loop-review ${GITHUB} in a claude tab in Orca, in ${made}.\n`)
  assert.equal(sh(made, 'rev-parse', 'HEAD'), rebased)
  sh(repo, 'worktree', 'remove', '--force', made)

  const stale = join(dir, 'stale')
  sh(repo, 'worktree', 'add', '-q', stale, 'fix')
  writeFileSync(log, '')
  oneLine(run(repo, GITHUB), `fix is checked out in ${stale}, which is not an open Orca worktree: remove that worktree or open it in Orca`)
  assert.doesNotMatch(readFileSync(log, 'utf8'), /worktree create|agent launch/)
})

test('a branch checked out after the holder check is never moved under that worktree', t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-race-')))
  t.after(() => rmSync(dir, { recursive: true }))
  const sh = (cwd, ...args) => {
    const result = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' })
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`)
    return result.stdout.trim()
  }
  const remote = join(dir, 'origin.git')
  const repo = join(dir, 'repo')
  const other = join(dir, 'other')
  sh(dir, 'init', '-q', '--bare', '-b', 'master', remote)
  sh(dir, 'clone', '-q', remote, repo)
  sh(repo, 'commit', '-q', '--allow-empty', '-m', 'base')
  sh(repo, 'push', '-q', 'origin', 'HEAD:master', 'HEAD:fix')
  sh(repo, 'fetch', '-q', 'origin')
  sh(repo, 'worktree', 'add', '-q', other, '-b', 'fix', 'origin/fix')
  const before = sh(other, 'rev-parse', 'HEAD')
  sh(repo, 'commit', '-q', '--allow-empty', '-m', 'newer')
  sh(repo, 'push', '-q', 'origin', 'HEAD:fix')
  const realGit = (args, cwd) => {
    if (args[0] === 'worktree') return ''
    const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
    return result.status === 0 ? result.stdout.trim() : null
  }
  const result = syncBranch({ branch: 'fix', tree: repo, git: realGit })
  assert.deepEqual(result, { ok: false, message: 'cannot move local fix up to origin: it changed or was checked out meanwhile' })
  assert.equal(sh(other, 'rev-parse', 'HEAD'), before)
  assert.equal(sh(repo, 'rev-parse', 'refs/heads/fix'), before)
})

const casedRepo = t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-case-')))
  t.after(() => rmSync(dir, { recursive: true }))
  const git = (args, cwd) => {
    const result = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' })
    return result.status === 0 ? result.stdout.trim() : null
  }
  const remote = join(dir, 'origin.git')
  const repo = join(dir, 'repo')
  const sh = (cwd, ...args) => {
    const out = git(args, cwd)
    assert.notEqual(out, null, args.join(' '))
    return out
  }
  sh(dir, 'init', '-q', '--bare', '-b', 'master', remote)
  sh(dir, 'init', '-q', '-b', 'master', repo)
  sh(repo, 'commit', '-q', '--allow-empty', '-m', 'base')
  const base = sh(repo, 'rev-parse', 'HEAD')
  sh(repo, 'remote', 'add', 'origin', remote)
  const tip = sh(repo, 'commit-tree', '-p', base, '-m', 'fix', 'HEAD^{tree}')
  sh(repo, 'push', '-q', remote, `${base}:refs/heads/master`, `${tip}:refs/heads/Kiko/fix`)
  return { dir, repo, base, tip, git, sh }
}

const orcaNamingRules = ({ dir, repo, git, sh }) => args => {
  const option = name => args[args.indexOf(name) + 1]
  if (args[1] === 'rm') {
    sh(repo, 'worktree', 'remove', option('--worktree').slice('path:'.length))
    return { ok: true }
  }
  const [base, wanted] = [option('--base-branch'), option('--branch')]
  const refs = sh(repo, 'for-each-ref', '--format=%(refname)').split('\n')
  const isCommit = /^[0-9a-f]{40}$/.test(base)
  if (!isCommit && !refs.includes(`refs/remotes/${base}`)) {
    return { ok: false, error: { message: `Base ref "${base}" was not found after fetching.` } }
  }
  const head = `refs/heads/${wanted}`
  const isReused = refs.includes(head)
  const isTaken = refs.some(ref => ref.toLowerCase() === head.toLowerCase()) ||
    (base !== `origin/${wanted}` && git(['rev-parse', '-q', '--verify', `refs/remotes/origin/${wanted}`], repo) !== null)
  const branch = !isReused && isTaken ? `${wanted}-2` : wanted
  const path = join(dir, option('--name'))
  sh(repo, 'worktree', 'add', '-q', ...(isReused ? [path, branch] : ['--no-track', '-b', branch, path, base]))
  return { ok: true, result: { worktree: { path, branch: `refs/heads/${branch}` } } }
}

const STORED_IN_ANOTHER_CASE = {
  'a remote folder': ({ repo, base, sh }) => sh(repo, 'update-ref', 'refs/remotes/origin/kiko/old', base),
  'a remote and a local folder': ({ repo, base, sh }) => {
    sh(repo, 'update-ref', 'refs/remotes/origin/kiko/old', base)
    sh(repo, 'update-ref', 'refs/heads/kiko/old', base)
  },
  'the local branch, behind,': ({ repo, base, sh }) => sh(repo, 'update-ref', 'refs/heads/kiko/fix', base),
  'a remote folder, with branch guessing off,': ({ repo, base, sh }) => {
    sh(repo, 'update-ref', 'refs/remotes/origin/kiko/old', base)
    sh(repo, 'config', 'checkout.guess', 'false')
  },
  'the packed local branch': ({ repo, tip, sh }) => {
    sh(repo, 'update-ref', 'refs/heads/kiko/fix', tip)
    sh(repo, 'pack-refs', '--all')
  }
}

for (const [stored, arrange] of Object.entries(STORED_IN_ANOTHER_CASE)) {
  test(`a worktree is created on the branch of the pull request when the repository holds ${stored} in another case`, t => {
    const cased = casedRepo(t)
    const { repo, tip, git, sh } = cased
    arrange(cased)
    const result = createTree({ forge: 'github', url: GITHUB, branch: 'Kiko/fix', tree: repo, git, orcaCall: orcaNamingRules(cased) })
    assert.equal(result.ok, true, result.message)
    assert.equal(sh(result.path, 'branch', '--show-current'), 'Kiko/fix')
    assert.equal(sh(result.path, 'rev-parse', 'HEAD'), tip)
    assert.equal(sh(result.path, 'config', 'branch.Kiko/fix.merge'), 'refs/heads/Kiko/fix')
    assert.doesNotMatch(sh(repo, 'for-each-ref', '--format=%(refname)', 'refs/heads'), /review-/)
  })
}

test('a branch checked out under another case is left alone, and no worktree is created for it', t => {
  const cased = casedRepo(t)
  const { dir, repo, base, git, sh } = cased
  const other = join(dir, 'other')
  sh(repo, 'worktree', 'add', '-q', '-b', 'kiko/fix', other, base)
  const result = createTree({ forge: 'github', url: GITHUB, branch: 'Kiko/fix', tree: repo, git, orcaCall: () => assert.fail('created') })
  assert.deepEqual(result, { ok: false, message: `Kiko/fix is checked out in ${other} under another case, which can be the same branch on this disk: switch that worktree to another branch, or finish its rebase or bisect` })
  assert.equal(sh(other, 'rev-parse', 'HEAD'), base)
})

test('a branch stored in the same case is created by Orca on the branch itself', t => {
  const cased = casedRepo(t)
  const { repo, tip, git, sh } = cased
  sh(repo, 'update-ref', 'refs/heads/Kiko/fix', tip)
  const orca = orcaNamingRules(cased)
  const asked = []
  const result = createTree({ forge: 'github', url: GITHUB, branch: 'Kiko/fix', tree: repo, git, orcaCall: args => (asked.push(args), orca(args)) })
  assert.equal(result.ok, true, result.message)
  assert.deepEqual(asked.map(args => [args[args.indexOf('--base-branch') + 1], args[args.indexOf('--branch') + 1]]), [['origin/Kiko/fix', 'Kiko/fix']])
})

const divergedPackedNamesake = ({ repo, base, sh }) => {
  const unpushed = sh(repo, 'commit-tree', '-p', base, '-m', 'unpushed', 'HEAD^{tree}')
  sh(repo, 'update-ref', 'refs/heads/kiko/fix', unpushed)
  sh(repo, 'pack-refs', '--all')
  return unpushed
}

test('unpushed commits on a branch stored in another case stop the review and stay reachable', t => {
  const cased = casedRepo(t)
  const { repo, git, sh } = cased
  const unpushed = divergedPackedNamesake(cased)
  const result = createTree({ forge: 'github', url: GITHUB, branch: 'Kiko/fix', tree: repo, git, orcaCall: () => assert.fail('created') })
  assert.deepEqual(result, { ok: false, message: 'local kiko/fix has commits origin does not (unpushed work, or a copy from before a force push): push it, or delete it with git branch -D kiko/fix' })
  assert.equal(sh(repo, 'rev-parse', 'kiko/fix'), unpushed)
})

const IN_PROGRESS = {
  'a rebase': ({ other, sh }) => sh(other, 'rebase', '-q', '--exec', 'false', 'HEAD~1'),
  'a bisect': ({ other, sh }) => sh(other, 'bisect', 'start'),
  'a rebase that updates it': ({ other, sh }) => {
    sh(other, 'switch', '-q', '-c', 'top')
    sh(other, 'commit', '-q', '--allow-empty', '-m', 'top')
    sh(other, 'rebase', '-q', '--update-refs', '--exec', 'false', 'HEAD~2')
  }
}

for (const [state, begin] of Object.entries(IN_PROGRESS)) {
  test(`a worktree in the middle of ${state} on the branch under another case is left alone`, t => {
    const cased = casedRepo(t)
    const { dir, repo, tip, git, sh } = cased
    sh(repo, 'update-ref', 'refs/heads/kiko/fix', tip)
    sh(repo, 'pack-refs', '--all')
    const other = join(dir, 'other')
    sh(repo, 'worktree', 'add', '-q', '--detach', other, tip)
    sh(other, 'symbolic-ref', 'HEAD', 'refs/heads/kiko/fix')
    spawnSync('git', ['-C', other, '-c', 'user.name=t', '-c', 'user.email=t@t', 'rebase', '--abort'])
    begin({ other, sh: (cwd, ...args) => spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]) })
    const result = syncBranch({ branch: 'Kiko/fix', tree: repo, git })
    assert.equal(result.ok, false)
    assert.match(result.message, new RegExp(`^Kiko/fix is checked out in ${other} under another case`))
  })
}

test('on a disk that does not ignore case, a branch spelled another way is another branch', t => {
  const cased = casedRepo(t)
  const { dir, repo, base, tip, git, sh } = cased
  divergedPackedNamesake(cased)
  sh(repo, 'worktree', 'add', '-q', join(dir, 'other'), 'kiko/fix')
  sh(repo, 'config', 'core.ignorecase', 'false')
  assert.deepEqual(syncBranch({ branch: 'Kiko/fix', tree: repo, git }), { ok: true, tip })
})

test('a git directory that cannot be found stops the sync', () => {
  const { git } = fakeGit({ 'rev-parse --path-format': null })
  assert.deepEqual(syncBranch({ branch: 'fix', tree: '/repo', git }), { ok: false, message: 'cannot list the worktrees of /repo' })
})

test('a half made worktree without its gitdir file does not stop the sync', t => {
  const { repo, tip, git, sh } = casedRepo(t)
  mkdirSync(join(repo, '.git', 'worktrees', 'half'), { recursive: true })
  assert.deepEqual(syncBranch({ branch: 'Kiko/fix', tree: repo, git }), { ok: true, tip })
  assert.equal(sh(repo, 'branch', '--show-current'), 'master')
})

test('local branches that cannot be listed stop the sync', () => {
  const { git } = fakeGit({ 'rev-parse refs/remotes': 'b', 'for-each-ref': null })
  assert.deepEqual(syncBranch({ branch: 'fix', tree: '/repo', git }), { ok: false, message: 'cannot list the local branches of /repo' })
})

test('a worktree that cannot be switched to the branch is removed', t => {
  const cased = casedRepo(t)
  const { repo, git, sh } = cased
  STORED_IN_ANOTHER_CASE['the packed local branch'](cased)
  const refusing = (args, cwd) => (args[0] === 'switch' ? null : git(args, cwd))
  const result = createTree({ forge: 'github', url: GITHUB, branch: 'Kiko/fix', tree: repo, git: refusing, orcaCall: orcaNamingRules(cased) })
  assert.equal(result.ok, false)
  assert.match(result.message, /^Orca put the worktree for Kiko\/fix on refs\/heads\/review-27-\S+ instead, it was removed$/)
  assert.equal(sh(repo, 'worktree', 'list').split('\n').length, 1)
})

test('the review tab is titled rev: with the repo and number, and only a worktree made for it is renamed too', () => {
  const renamed = []
  const named = []
  const renameTab = spec => renamed.push(spec) && { ok: true }
  const nameWorkspace = spec => named.push(spec) && { ok: true }
  review({ renameTab, nameWorkspace })
  assert.deepEqual(renamed, [{ handle: 'term_1', title: 'rev: dotfiles#27' }])
  assert.deepEqual(named, [])
  review({
    currentBranch: 'master',
    pull: () => ({ url: GITHUB, open: true, branch: 'fix' }),
    trees: () => [],
    create: () => ({ ok: true, path: '/trees/review-27', created: true }),
    renameTab,
    nameWorkspace
  })
  assert.deepEqual(named, [{ tree: '/trees/review-27', title: 'rev: dotfiles#27' }])
})

test('a review that starts but cannot be labeled still succeeds and says why', () => {
  const result = review({
    renameTab: () => ({ ok: false, error: { message: 'terminal_handle_stale' } })
  })
  assert.equal(result.ok, true)
  assert.match(result.message, / It is not labeled rev: dotfiles#27: terminal_handle_stale\.$/)
  const multiline = review({
    renameTab: () => ({ ok: false, error: { message: 'first\nsecond' } })
  })
  assert.doesNotMatch(multiline.message, /\n/)
  assert.match(multiline.message, /^Started .* It is not labeled rev: dotfiles#27: first second\.$/)
  const numeric = review({ renameTab: () => ({ ok: false, error: { message: 42 } }) })
  assert.equal(numeric.ok, true)
  assert.match(numeric.message, /It is not labeled rev: dotfiles#27: 42\.$/)
  const noHandle = review({ launch: () => ({ ok: true }) })
  assert.match(noHandle.message, /It is not labeled rev: dotfiles#27: Orca did not return the tab handle\.$/)
})

const openReview = (t, { agent, caller, orca }) => {
  const { dir, fake, checkout, runAs } = sandbox(t)
  const tree = checkout("it's here", origin)
  const log = join(dir, 'orca.log')
  fake('gh', `echo '${JSON.stringify({ url: GITHUB, state: 'OPEN', headRefName: 'master', isCrossRepository: false })}'`)
  fake('grok', 'exit 0')
  fake('orca', `printf '%s\\n' "$@" >> '${log}'\n${orca}`)
  const { status, stdout } = runAs(agent, tree, GITHUB, caller)
  assert.equal(status, 0, stdout)
  assert.doesNotMatch(stdout, /not labeled/)
  return { dir, tree, stdout, sent: readFileSync(log, 'utf8') }
}

const CALLER = 'repo-id::/caller'
const TAB_CREATED = JSON.stringify({ ok: true, result: { terminal: { handle: 'term_2' } } })
const ORCA_WITH_TABS = `case "$1 $2" in 'terminal create') echo '${TAB_CREATED}' ;; *) echo '${ORCA_OK}' ;; esac`

for (const [agent, command] of [
  ['claude', /^cd .* && claude --dangerously-skip-permissions --model sonnet --effort medium -- .*microlink-loop-review/m],
  ['gemini', /^cd .* && agy --dangerously-skip-permissions --settings .*trustedWorkspaces.* --prompt-interactive .*microlink-loop-review/m],
  ['grok', /^cd .* && grok --permission-mode bypassPermissions -- .*microlink-loop-review/m]
]) test(`started from another workspace, a ${agent} review is a tab of that workspace, working in the checkout`, t => {
  const { dir, tree, stdout, sent } = openReview(t, { agent, caller: CALLER, orca: ORCA_WITH_TABS })
  assert.ok(sent.includes(`terminal\ncreate\n--worktree\nid:${CALLER}\n--title\nrev: dotfiles#27\n--keep-open\n--command\n`), sent)
  assert.match(sent, command)
  assert.doesNotMatch(sent, /agent\nlaunch|--focus/)
  assert.ok(sent.includes('--terminal\nterm_2\n--title\nrev: dotfiles#27\n'), sent)
  assert.ok(stdout.includes(`in your workspace, working in ${tree}`), stdout)
  assert.equal(readFileSync(join(dir, 'claude', 'tabs', 'term_2'), 'utf8'), CALLER_TAB)
})

for (const [where, caller, orca] of [
  ['outside Orca', '', ORCA_WITH_TABS],
  ['from the workspace holding the branch', CALLER, `case "$1 $2" in 'worktree show') echo '{"ok":true,"result":{"worktree":{"id":"${CALLER}"}}}' ;; *) echo '${ORCA_OK}' ;; esac`],
  ['from a workspace Orca no longer has', CALLER, `case "$1 $2" in 'terminal create') echo '{"ok":false,"error":{"code":"selector_not_found"}}'; exit 1 ;; *) echo '${ORCA_OK}' ;; esac`]
]) test(`started ${where}, a review is launched in the checkout it reviews`, t => {
  const { tree, stdout, sent } = openReview(t, { agent: 'claude', caller, orca })
  assert.ok(sent.includes(`agent\nlaunch\n--agent\nclaude\n--worktree\npath:${tree}\n--prompt\n/microlink-loop-review ${GITHUB}\n--model\nsonnet\n--effort\nmedium\n--surface\nterminal\n--json\n`), sent)
  assert.ok(!stdout.includes('in your workspace'), stdout)
})

test('a tab Orca refuses for any other reason is not retried elsewhere', () => {
  const calls = []
  const refused = { ok: false, error: { code: 'runtime_unavailable' } }
  const spec = { agent: 'claude', url: GITHUB, tree: '/t', caller: CALLER }
  assert.equal(launchReview({ spec, shell: '/bin/zsh', orcaCall: args => (calls.push(args), refused) }), refused)
  assert.equal(calls.length, 1)
})

const listed = (...terminals) => ({ ok: true, result: { terminals } })

const createdReview = (over = {}) => {
  const closed = []
  const result = review({
    currentBranch: 'master',
    pull: () => ({ url: GITHUB, open: true, branch: 'fix' }),
    create: () => ({ ok: true, path: '/trees/review-27', created: true }),
    tabsIn: () => listed({ handle: 'term_shell', lastOutputAt: null }),
    now: () => 1_000,
    closeTab: ({ handle }) => (closed.push(handle), { ok: true }),
    ...over
  })
  return { result, closed }
}

const tabsOverTime = (...listings) => () => (listings.length > 1 ? listings.shift() : listings[0])

test('the empty shell of a worktree made for the review is closed, and its reviewer is not', () => {
  const shell = { handle: 'term_shell', lastOutputAt: null }
  const { result, closed } = createdReview({
    tabsIn: tabsOverTime(listed(shell), listed({ ...shell, lastOutputAt: 1_600 }, { handle: 'term_1', lastOutputAt: 1_700 }))
  })
  assert.equal(result.ok, true)
  assert.deepEqual(closed, ['term_shell'])
})

test('a shell that printed after it started, or that opened later, is kept', () => {
  const shell = { handle: 'term_shell', lastOutputAt: null }
  const printedAt = lastOutputAt => createdReview({ tabsIn: tabsOverTime(listed(shell), listed({ ...shell, lastOutputAt })) }).closed
  assert.deepEqual(printedAt(6_000), ['term_shell'])
  assert.deepEqual(printedAt(6_001), [])
  assert.deepEqual(printedAt(undefined), [])
  assert.deepEqual(createdReview({ tabsIn: tabsOverTime(listed(), listed(shell)) }).closed, [])
  assert.deepEqual(createdReview({ tabsIn: tabsOverTime(listed(shell), listed()) }).closed, [])
})

test('tabs that cannot be listed leave the shell open, the review started, and say so', () => {
  const shells = listed({ handle: 'term_shell', lastOutputAt: null })
  const unreachable = { ok: false, error: { message: 'unreachable' } }
  for (const listings of [[unreachable, shells], [shells, unreachable]]) {
    const { result, closed } = createdReview({ tabsIn: tabsOverTime(...listings) })
    assert.equal(result.ok, true)
    assert.match(result.message, / Its empty shell tab stayed open: unreachable\.$/)
    assert.deepEqual(closed, [])
  }
})

test('a slow first listing does not widen the 5 seconds', () => {
  const shell = { handle: 'term_shell', lastOutputAt: null }
  const listings = tabsOverTime(listed(shell), listed({ ...shell, lastOutputAt: 7_000 }))
  let clock = 1_000
  const tabsIn = () => {
    clock += 6_000
    return listings()
  }
  assert.deepEqual(createdReview({ tabsIn, now: () => clock }).closed, [])
})

test('no shell is closed in a worktree the review did not make', () => {
  assert.deepEqual(createdReview({ create: () => ({ ok: true, path: '/trees/review-27' }) }).closed, [])
  assert.deepEqual(createdReview({ currentBranch: 'fix', tree: '/repo' }).closed, [])
})

test('the shell stays until the review has launched and its claim is recorded', () => {
  assert.deepEqual(createdReview({ launch: () => ({ ok: false }) }).closed, [])
  assert.deepEqual(createdReview({ launch: () => ({ ok: true }) }).closed, [])
  assert.deepEqual(createdReview({ record: () => false, pause: () => {} }).closed, ['term_1'])
  const order = []
  createdReview({ record: () => order.push('recorded'), closeTab: () => (order.push('closed'), { ok: true }) })
  assert.deepEqual(order, ['recorded', 'closed'])
})

test('a shell that cannot be closed leaves the review started and says so', () => {
  const { result } = createdReview({ closeTab: () => ({ ok: false, error: { message: 'busy' } }) })
  assert.equal(result.ok, true)
  assert.match(result.message, / Its empty shell tab stayed open: busy\.$/)
})

test('a worktree made for the review nests under the workspace that asked for it', () => {
  const spec = { repoRoot: '/repo', branch: 'fix', forge: 'github', number: '27' }
  const args = createTreeArgs({ ...spec, caller: 'repo-id::/caller' })
  assert.equal(args[args.indexOf('--parent-worktree') + 1], 'id:repo-id::/caller')
  assert.equal(args.includes('--no-parent'), false)
  assert.equal(createTreeArgs(spec).includes('--no-parent'), true)
})

test('a checkout deleted from disk stops with one line instead of opening a tab that fails', () => {
  const result = review({ exists: () => false, launch: () => assert.fail('launched') })
  assert.deepEqual(result, { ok: false, message: '/repo no longer exists: run git worktree prune in its repository' })
})

test('a pull request that already has a reviewer is not launched again, and the refusal names its tab', () => {
  const result = review({ claim: () => ({ ok: false, handle: 'term_live' }), launch: () => assert.fail('launched a second reviewer') })
  assert.equal(result.ok, false)
  assert.match(result.message, /already running in term_live/)
  assert.match(result.message, /orca terminal close --terminal term_live/)
})

test('a claim record is retried before the tab is closed', () => {
  let calls = 0
  const closed = []
  const result = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => {
      calls += 1
      return calls > 1
    },
    closeTab: spec => { closed.push(spec); return { ok: true } }
  })
  assert.equal(result.ok, true)
  assert.equal(calls, 2)
  assert.deepEqual(closed, [])
})

test('a review whose claim was not recorded closes the tab it opened', () => {
  const order = []
  const result = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => { order.push('record'); return false },
    closeTab: spec => { order.push(spec); return { ok: true } },
    release: spec => { order.push(spec); return true }
  })
  assert.equal(result.ok, false)
  assert.deepEqual(order, [
    'record', 'record', 'record', 'record', 'record',
    { handle: 'term_1' },
    { ok: true, path: '/claim', token: 'abc' }
  ])
  assert.match(result.message, /tab was closed/)
  assert.doesNotMatch(result.message, /2 minutes/)
  assert.doesNotMatch(result.message, /Started/)
})

test('a tab that stays open after a missed claim has to be closed', () => {
  const order = []
  const result = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => { order.push('record'); return false },
    closeTab: () => { order.push('close'); return { ok: false } },
    release: () => { order.push('release'); return true }
  })
  assert.equal(result.ok, false)
  assert.deepEqual(order, ['record', 'record', 'record', 'record', 'record', 'close', 'record'])
  assert.match(result.message, /orca terminal close --terminal term_1/)
  assert.match(result.message, /not recorded/)
  assert.doesNotMatch(result.message, /2 minutes/)
  assert.doesNotMatch(result.message, /tab was closed/)
})

test('a record that throws is tried again, and a record that keeps throwing closes the tab', () => {
  let calls = 0
  const closed = []
  const once = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => {
      calls += 1
      if (calls === 1) throw new Error('full')
      return true
    },
    closeTab: spec => { closed.push(spec); return { ok: true } }
  })
  assert.equal(once.ok, true)
  assert.equal(calls, 2)
  assert.deepEqual(closed, [])

  const stuck = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => { throw new Error('full') },
    closeTab: spec => { closed.push(spec); return { ok: true } },
    release: () => true
  })
  assert.equal(stuck.ok, false)
  assert.deepEqual(closed, [{ handle: 'term_1' }])
  assert.match(stuck.message, /tab was closed/)
})

test('a missed claim is recorded when the open tab cannot be closed', () => {
  let calls = 0
  const released = []
  const result = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => {
      calls += 1
      return calls > 5
    },
    closeTab: () => ({ ok: false }),
    release: spec => { released.push(spec); return true }
  })
  assert.equal(result.ok, true)
  assert.equal(calls, 6)
  assert.deepEqual(released, [])
  assert.match(result.message, /Started/)
})

test('a record that throws still closes the tab it opened', () => {
  const order = []
  const result = review({
    claim: () => ({ ok: true, path: '/no/such/claim', token: 'abc' }),
    record: () => { order.push('record'); throw new Error('ENOSPC') },
    closeTab: spec => { order.push(spec); return { ok: true } },
    release: spec => { order.push(spec); return true }
  })
  assert.equal(result.ok, false)
  assert.deepEqual(order, [
    'record', 'record', 'record', 'record', 'record',
    { handle: 'term_1' },
    { ok: true, path: '/no/such/claim', token: 'abc' }
  ])
  assert.match(result.message, /tab was closed/)
  assert.doesNotMatch(result.message, /2 minutes/)
})

test('a record that throws after the handle is published keeps the tab', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-claim-'))
  const path = join(dir, 'claim.json')
  writeFileSync(path, JSON.stringify({ url: GITHUB, token: 'abc', handle: 'term_1' }))
  const closed = []
  try {
    const result = review({
      claim: () => ({ ok: true, path, token: 'abc' }),
      record: () => { throw new Error('ENOSPC') },
      closeTab: spec => { closed.push(spec); return { ok: true } }
    })
    assert.equal(result.ok, true)
    assert.deepEqual(closed, [])
    assert.match(result.message, /Started/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a missed record waits before the next try', () => {
  const waits = []
  const missed = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => false,
    closeTab: () => ({ ok: true }),
    release: () => true,
    pause: ms => waits.push(ms)
  })
  assert.equal(missed.ok, false)
  assert.deepEqual(waits, [20, 20, 20, 20])
  assert.match(missed.message, /tab was closed/)

  const landed = []
  const started = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => true,
    pause: ms => landed.push(ms)
  })
  assert.equal(started.ok, true)
  assert.deepEqual(landed, [])
})

test('the default pause between missed records actually waits', () => {
  const started = Date.now()
  const result = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => false,
    closeTab: () => ({ ok: true }),
    release: () => true
  })
  const elapsed = Date.now() - started
  assert.equal(result.ok, false)
  assert.ok(elapsed >= 60, String(elapsed))
})

test('a failed close does not wait before its last record', () => {
  const waits = []
  let calls = 0
  const result = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => {
      calls += 1
      return calls > 5
    },
    closeTab: () => ({ ok: false }),
    pause: ms => waits.push(ms)
  })
  assert.equal(result.ok, true)
  assert.equal(calls, 6)
  assert.deepEqual(waits, [20, 20, 20, 20])
})

test('a later false record does not close a tab whose claim could not be read', () => {
  let calls = 0
  const dir = mkdtempSync(join(tmpdir(), 'review-claim-'))
  const closed = []
  try {
    const result = review({
      claim: () => ({ ok: true, path: dir, token: 'abc' }),
      record: () => {
        calls += 1
        if (calls === 1) throw new Error('ENOSPC')
        return false
      },
      closeTab: spec => { closed.push(spec); return { ok: true } }
    })
    assert.equal(result.ok, false)
    assert.deepEqual(closed, [])
    assert.match(result.message, /could not be read/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a later readable claim for another token still closes the tab', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-claim-'))
  const closed = []
  let calls = 0
  try {
    const result = review({
      claim: () => ({ ok: true, path: dir, token: 'abc' }),
      record: () => {
        calls += 1
        if (calls === 2) {
          rmSync(dir, { recursive: true, force: true })
          writeFileSync(dir, JSON.stringify({ url: GITHUB, token: 'other', handle: 'term_1' }))
        }
        throw new Error('EIO')
      },
      closeTab: spec => { closed.push(spec); return { ok: true } },
      release: () => true
    })
    assert.equal(result.ok, false)
    assert.equal(calls, 5)
    assert.deepEqual(closed, [{ handle: 'term_1' }])
    assert.match(result.message, /tab was closed/)
    assert.doesNotMatch(result.message, /could not be read/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a record that lands after an unreadable read keeps the tab', () => {
  let calls = 0
  const dir = mkdtempSync(join(tmpdir(), 'review-claim-'))
  const closed = []
  try {
    const result = review({
      claim: () => ({ ok: true, path: dir, token: 'abc' }),
      record: () => {
        calls += 1
        if (calls === 1) throw new Error('EIO')
        return true
      },
      closeTab: spec => { closed.push(spec); return { ok: true } }
    })
    assert.equal(result.ok, true)
    assert.equal(calls, 2)
    assert.deepEqual(closed, [])
    assert.match(result.message, /Started/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an unreadable claim does not close the tab', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-claim-'))
  const closed = []
  try {
    const result = review({
      claim: () => ({ ok: true, path: dir, token: 'abc' }),
      record: () => { throw new Error('ENOSPC') },
      closeTab: spec => { closed.push(spec); return { ok: true } }
    })
    assert.equal(result.ok, false)
    assert.deepEqual(closed, [])
    assert.match(result.message, /could not be read/)
    assert.match(result.message, /term_1/)
    assert.doesNotMatch(result.message, /tab was closed/)
    assert.doesNotMatch(result.message, /2 minutes/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed close whose next read cannot be read says the claim could not be read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-claim-'))
  let calls = 0
  const closed = []
  try {
    const result = review({
      claim: () => ({ ok: true, path: dir, token: 'abc' }),
      record: () => {
        calls += 1
        if (calls <= 5) return false
        throw new Error('EIO')
      },
      closeTab: () => { closed.push('close'); return { ok: false } }
    })
    assert.equal(result.ok, false)
    assert.equal(calls, 6)
    assert.deepEqual(closed, ['close'])
    assert.match(result.message, /could not be read/)
    assert.match(result.message, /term_1/)
    assert.doesNotMatch(result.message, /was not recorded/)
    assert.doesNotMatch(result.message, /tab was closed/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a published handle for another token does not keep this tab', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-claim-'))
  const path = join(dir, 'claim.json')
  writeFileSync(path, JSON.stringify({ url: GITHUB, token: 'other', handle: 'term_1' }))
  const closed = []
  try {
    const result = review({
      claim: () => ({ ok: true, path, token: 'abc' }),
      record: () => { throw new Error('ENOSPC') },
      closeTab: spec => { closed.push(spec); return { ok: true } }
    })
    assert.equal(result.ok, false)
    assert.deepEqual(closed, [{ handle: 'term_1' }])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a release that throws on a failed launch says to wait', () => {
  const result = review({
    claim: () => ({ ok: true, path: '/claim' }),
    launch: () => ({ ok: false, error: { message: 'no' } }),
    release: () => { throw new Error('ENOSPC') }
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /could not be released/)
  assert.match(result.message, /2 minutes/)
})

test('a release that throws after the tab is closed says to wait', () => {
  const result = review({
    claim: () => ({ ok: true, path: '/no/such/claim', token: 'abc' }),
    record: () => { throw new Error('ENOSPC') },
    closeTab: () => ({ ok: true }),
    release: () => { throw new Error('ENOSPC') }
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /tab was closed/)
  assert.match(result.message, /2 minutes/)
})

test('a closed tab whose claim remains says to wait', () => {
  const result = review({
    claim: () => ({ ok: true, path: '/claim', token: 'abc' }),
    record: () => false,
    closeTab: () => ({ ok: true }),
    release: () => false
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /tab was closed/)
  assert.match(result.message, /2 minutes/)
})

test('a failed launch that cannot release the claim says to wait', () => {
  const result = review({
    claim: () => ({ ok: true, path: '/claim' }),
    launch: () => ({ ok: false, error: { message: 'no' } }),
    release: () => false
  })
  assert.equal(result.ok, false)
  assert.match(result.message, /could not be released/)
  assert.match(result.message, /2 minutes/)
})

test('a launch that returns no tab handle is not recorded', () => {
  const recorded = []
  const result = review({ launch: () => ({ ok: true, result: {} }), record: spec => recorded.push(spec) })
  assert.equal(result.ok, true)
  assert.deepEqual(recorded, [])
  assert.match(result.message, /Orca did not return the tab handle/)
})

test('the launched tab is recorded, and a failed launch releases the claim', () => {
  const recorded = []
  const released = []
  const started = review({ claim: () => ({ ok: true, path: '/claim' }), record: spec => { recorded.push(spec); return true } })
  assert.equal(started.ok, true)
  assert.deepEqual(recorded, [{ ok: true, path: '/claim', url: GITHUB, handle: 'term_1' }])
  const failed = review({ claim: () => ({ ok: true, path: '/claim' }), launch: () => ({ ok: false, error: { message: 'no' } }), release: spec => { released.push(spec); return true } })
  assert.equal(failed.ok, false)
  assert.deepEqual(released, [{ ok: true, path: '/claim' }])
  assert.doesNotMatch(failed.message, /could not be released/)
})

test('only a connected tab that is not orphaned counts as a running reviewer', () => {
  const terminal = over => ({ ok: true, result: { terminal: { connected: true, orphaned: false, ...over } } })
  assert.equal(isTerminalAlive(terminal()), true)
  assert.equal(isTerminalAlive(terminal({ connected: false })), false)
  assert.equal(isTerminalAlive(terminal({ orphaned: true })), false)
  assert.equal(isTerminalAlive({ ok: false, result: { terminal: { connected: true, orphaned: false } } }), false)
})

test('a claim that has not recorded a tab yet is refused until it goes stale', () => {
  const result = review({ claim: () => ({ ok: false, handle: null }), launch: () => assert.fail('launched') })
  assert.equal(result.ok, false)
  assert.match(result.message, /is starting/)
  assert.match(result.message, /2 minutes/)
})

test('a claim is written under the default reviews cache', t => {
  const { dir, fake, checkout } = sandbox(t)
  const here = checkout('dotfiles', origin)
  const home = join(dir, 'home')
  mkdirSync(home)
  fake('gh', `echo '${JSON.stringify({ url: GITHUB, state: 'OPEN', headRefName: 'master', isCrossRepository: false })}'`)
  fake('orca', `echo '${ORCA_OK}'`)
  const env = { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HOME: home, ORCA_TERMINAL_HANDLE: CALLER_TAB, ORCA_TABS_WATCH: 'off' }
  delete env.CLAUDE_CONFIG_DIR
  delete env.ORCA_TABS_STATE_DIR
  const result = spawnSync(process.execPath, [entry('claude'), `--target=${GITHUB}`], { cwd: here, encoding: 'utf8', env })
  assert.equal(result.stderr, '')
  assert.equal(result.status, 0, result.stdout)
  assert.equal(readdirSync(join(home, '.cache', 'orca-tabs', 'reviews')).some(name => name.endsWith('.json')), true)
  assert.equal(readFileSync(join(home, '.claude', 'tabs', 'term_1'), 'utf8'), CALLER_TAB)
})

test('a claim state path that is a file stops with one line and does not launch', t => {
  const { dir, fake, checkout, run } = sandbox(t)
  const here = checkout('dotfiles', origin)
  const log = join(dir, 'calls')
  writeFileSync(join(dir, 'state'), '')
  fake('gh', `echo '${JSON.stringify({ url: GITHUB, state: 'OPEN', headRefName: 'master', isCrossRepository: false })}'`)
  fake('orca', `echo "orca $*" >> '${log}'; echo '${ORCA_OK}'`)
  const result = run(here, GITHUB)
  assert.equal(result.stderr, '')
  assert.equal(result.status, 1)
  assert.match(result.stdout, /^review: cannot claim the review: ENOTDIR: /)
  assert.doesNotMatch(readFileSync(log, 'utf8'), /agent launch/)
})

test('a second start is refused while the recorded tab is connected', t => {
  const { dir, fake, checkout, run } = sandbox(t)
  const here = checkout('dotfiles', origin)
  const log = join(dir, 'calls')
  const alive = JSON.stringify({ ok: true, result: { terminal: { connected: true, orphaned: false } } })
  fake('gh', `echo '${JSON.stringify({ url: GITHUB, state: 'OPEN', headRefName: 'master', isCrossRepository: false })}'`)
  fake('orca', `echo "orca $*" >> '${log}'\ncase "$1 $2" in\n  "terminal show") echo '${alive}' ;;\n  *) echo '${ORCA_OK}' ;;\nesac`)
  assert.equal(run(here, GITHUB).status, 0)
  const again = run(here, GITHUB)
  assert.equal(again.status, 1)
  assert.match(again.stdout, /already running in term_1/)
  assert.equal(readFileSync(log, 'utf8').split('\n').filter(line => line.includes('agent launch')).length, 1)
})

test('a watcher inherits no variable that names the calling terminal', () => {
  const caller = ['ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'ORCA_TAB_ID', 'ORCA_WORKTREE_ID', 'ORCA_WORKSPACE_ID', 'ORCA_AGENT_PANE']
  const env = Object.fromEntries([...caller, 'ORCA_USER_DATA_PATH', 'PATH'].map(name => [name, name]))
  assert.deepEqual(withoutCaller(env), { ORCA_USER_DATA_PATH: 'ORCA_USER_DATA_PATH', PATH: 'PATH' })
})

test('the watcher works from the main checkout, or the tree itself when git cannot list', () => {
  assert.equal(mainTreeFor('/trees/review-7', () => 'worktree /repo\nHEAD a\n\nworktree /trees/review-7\nHEAD a\n'), '/repo')
  assert.equal(mainTreeFor('/trees/review-7', () => null), '/trees/review-7')
})

test('an orca call takes the time limit it is given', t => {
  const bin = mkdtempSync(join(tmpdir(), 'review-orca-'))
  const { PATH } = process.env
  t.after(() => {
    process.env.PATH = PATH
    rmSync(bin, { recursive: true, force: true })
  })
  writeFileSync(join(bin, 'orca'), `#!/bin/sh\nexec sleep 2\n`, { mode: 0o755 })
  process.env.PATH = `${bin}:${PATH}`
  assert.match(orcaOr(['worktree', 'rm'], { timeout: 100 }).error.message, /ETIMEDOUT/)
})
