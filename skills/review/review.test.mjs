import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { launchArgs } from './lib.mjs'
import { failureLine, openTrees, pullRequest, readOrca, startReview, targetOf } from './review.mjs'

const GITHUB = 'https://github.com/Kikobeats/dotfiles/pull/27'
const GITLAB = 'https://gitlab.com/microlink/api/-/merge_requests/2097'
const origin = 'git@github.com:Kikobeats/dotfiles.git'

const review = (over = {}) =>
  startReview({
    agent: 'claude',
    tree: '/repo',
    origin,
    pull: () => ({ url: GITHUB, open: true }),
    worktree: () => ({ ok: true }),
    trees: () => [],
    launch: () => ({ ok: true }),
    ...over
  })

const entry = agent => join(import.meta.dirname, agent, 'start.mjs')

const sandbox = t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-run-')))
  t.after(() => rmSync(dir, { recursive: true }))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  const fake = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  for (const name of ['gh', 'glab', 'orca', 'grok']) fake(name, `echo "unexpected ${name} $*" >&2; exit 9`)
  const git = (tree, ...args) => assert.equal(spawnSync('git', ['-C', tree, ...args]).status, 0, args.join(' '))
  const checkout = (name, remote) => {
    const tree = join(dir, name)
    mkdirSync(tree)
    git(tree, 'init', '-q')
    git(tree, 'remote', 'add', 'origin', remote)
    return tree
  }
  const runAs = (agent, cwd, ...args) =>
    spawnSync(process.execPath, [entry(agent), ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }
    })
  const run = (cwd, ...args) => runAs('claude', cwd, ...args)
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
  const here = checkout('hub', origin)
  fake('gh', `echo '${OPEN_PR}'`)
  const cases = [
    [`echo '${CLOSED_ORCA}'; exit 1`, 'cannot reach Orca: Start the Orca app first.'],
    ['echo "Orca is not running" >&2; exit 1', 'cannot reach Orca: Orca is not running'],
    ['echo Starting...; echo "Orca is not running" >&2; exit 1', 'cannot reach Orca: Orca is not running'],
    [`echo '{"ok":false,"error":{"code":"selector_not_found","message":"selector_not_found"}}'; exit 1`, `${here} is not open in Orca`],
    ['echo null', 'cannot reach Orca: unexpected reply from orca'],
    [`case "$1" in worktree) echo '{"ok":true}';; *) echo 'null';; esac`, 'orca agent launch failed: unexpected reply from orca'],
    [`case "$1" in worktree) echo '{"ok":true}';; *) printf '%s' '{"ok":false,"error":{"message":"first\\nsecond"}}';; esac`, 'orca agent launch failed: first second']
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
  const mr = { web_url: GITLAB, state: 'opened', source_branch: 'x', source_project_id: 1, target_project_id: 1 }
  fake('glab', `echo "glab in $PWD" >> '${log}'; echo '${JSON.stringify(mr)}'`)
  fake('orca', `echo "orca $*" >> '${log}'; case "$1 $2" in "worktree list") cat '${list}';; *) echo '{"ok":true}';; esac`)
  const result = run(here, GITLAB)
  assert.equal(result.stderr, '')
  assert.equal(result.stdout, `Started /microlink-loop-review ${GITLAB} in a claude tab in Orca, in ${api}.\n`)
  const calls = readFileSync(log, 'utf8')
  assert.ok(calls.includes(`glab in ${api}\n`))
  assert.ok(calls.includes('orca worktree list --limit 10000 --json\n'))
})

for (const agent of ['claude', 'grok']) test(`a url of another repo is reviewed by ${agent} in the checkout of its branch`, t => {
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
  fake('orca', `echo "orca $*" >> '${log}'; case "$1 $2" in "worktree list") cat '${list}';; *) echo '{"ok":true}';; esac`)
  fake('grok', `echo "grok $*" >> '${log}'`)
  const result = runAs(agent, here, `${GITHUB}/files`)
  assert.equal(result.stderr, '')
  assert.equal(result.stdout, `Started /microlink-loop-review ${GITHUB} in a ${agent} tab in Orca, in ${feature}.\n`)
  const calls = readFileSync(log, 'utf8')
  assert.match(calls, new RegExp(`gh in ${main}\\n`))
  assert.match(calls, new RegExp(`orca agent launch --agent ${agent} --worktree path:${feature} `))
  const trust = `grok --trust --cwd ${feature} models\n`
  if (agent === 'grok') assert.ok(calls.indexOf(trust) !== -1 && calls.indexOf(trust) < calls.indexOf('orca agent launch'), calls)
  else assert.doesNotMatch(calls, /^grok /m)
})

test('a grok review that cannot trust its folder stops before launching', t => {
  const { dir, fake, checkout, runAs } = sandbox(t)
  const here = checkout('dotfiles', origin)
  const log = join(dir, 'calls')
  fake('gh', `echo '${JSON.stringify({ url: GITHUB, state: 'OPEN', headRefName: 'master', isCrossRepository: false })}'`)
  fake('orca', `echo "orca $*" >> '${log}'; echo '{"ok":true}'`)
  fake('grok', 'echo "not signed in" >&2; exit 1')
  const result = runAs('grok', here, GITHUB)
  assert.equal(result.status, 1)
  assert.equal(result.stdout, `review: grok cannot trust ${here}: not signed in\n`)
  assert.doesNotMatch(readFileSync(log, 'utf8'), /agent launch/)
})

test('each entry runs from its real path and through the linked skill directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-link-'))
  const files = ['claude', 'grok'].flatMap(agent => {
    const link = join(dir, `review-${agent}`)
    symlinkSync(join(import.meta.dirname, agent), link)
    return [entry(agent), join(link, 'start.mjs')]
  })
  for (const file of files) {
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

test('one argument is the target, and a second is refused', () => {
  assert.deepEqual(targetOf(['node', 'review.mjs']), { ok: true, target: null })
  assert.deepEqual(targetOf(['node', 'review.mjs', ' 2097 ']), { ok: true, target: '2097' })
  assert.equal(targetOf(['node', 'review.mjs', '2097', 'extra']).ok, false)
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
    launch: spec => {
      seen.launch = spec
      return { ok: true }
    }
  })
  return { result, seen }
}

test('a url of another repo is reviewed in the tree on its branch, then the main one, then any', () => {
  const { seen } = reviewElsewhere([OTHER, MAIN, FEATURE], 'fix-login')
  assert.deepEqual(seen.repos, ['gitlab.com/microlink/api'])
  assert.deepEqual(seen.pull, { forge: 'gitlab', target: GITLAB, tree: '/other' })
  assert.deepEqual(seen.launch, { agent: 'claude', url: GITLAB, tree: '/feature' })
  assert.equal(seen.worktree, '/feature')
  assert.equal(reviewElsewhere([MAIN, FEATURE], 'fix-login', { worktree: NOT_OPEN }).result.message, '/feature is not open in Orca')
  assert.equal(reviewElsewhere([OTHER, MAIN], 'fix-login').seen.launch.tree, '/main')
  assert.equal(reviewElsewhere([OTHER, MAIN, FEATURE], null).seen.launch.tree, '/main')
  assert.equal(reviewElsewhere([OTHER], 'fix-login').seen.launch.tree, '/other')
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

test('a url of this checkout never looks for another one', () => {
  const result = review({ target: GITHUB, trees: () => assert.fail('looked') })
  assert.match(result.message, /in \/repo\.$/)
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
  assert.deepEqual(calls[0], ['gh', 'pr', 'view', GITHUB, '--json', 'url,state,headRefName,isCrossRepository'])
  assert.equal(github.branch, 'fix-login')
  const gitlab = pullRequest({ forge: 'gitlab', target: null, tree: '/repo', runCommand })
  assert.equal(gitlab.open, true)
  assert.equal(gitlab.url, GITLAB)
  assert.equal(gitlab.branch, 'fix-api')
  assert.deepEqual(calls[1], ['glab', 'mr', 'view', '--output', 'json'])
  assert.equal(pullRequest({ forge: 'github', target: null, tree: '/repo', runCommand: () => JSON.stringify({ url: GITHUB, state: 'CLOSED' }) }).open, false)
  assert.equal(pullRequest({ forge: 'gitlab', target: null, tree: '/repo', runCommand: () => JSON.stringify({ web_url: GITLAB, state: 'merged' }) }).open, false)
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
  assert.deepEqual(readOrca(() => JSON.stringify({ ok: true }), launchArgs({ url: GITHUB, tree: '/repo' })).ok, true)
  assert.throws(() => readOrca(() => {
    throw new Error('down')
  }, []))
})
