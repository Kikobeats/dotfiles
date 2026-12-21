import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { closeTabArgs, folderTrustArgs, forgeOf, isPullRequestUrl, launchArgs, nameWorkspaceArgs, pullRequestRepo, remoteRepo, renameTabArgs, reviewPrompt, reviewTitle } from './lib.mjs'

const GITLAB = 'https://gitlab.com/microlink/api/-/merge_requests/2097'
const GITHUB = 'https://github.com/Kikobeats/dotfiles/pull/27'

test('a pull request url names its repo, any case, nested gitlab groups included', () => {
  assert.equal(pullRequestRepo(GITLAB), 'gitlab.com/microlink/api')
  assert.equal(pullRequestRepo(GITHUB), 'github.com/kikobeats/dotfiles')
  assert.equal(pullRequestRepo('https://gitlab.com/group/sub/project/-/merge_requests/1'), 'gitlab.com/group/sub/project')
  assert.equal(pullRequestRepo('https://github.com/Kikobeats/dotfiles'), null)
  assert.equal(pullRequestRepo(`${GITHUB}/files`), 'github.com/kikobeats/dotfiles')
  assert.equal(pullRequestRepo(`${GITHUB}?diff=1`), 'github.com/kikobeats/dotfiles')
  assert.equal(pullRequestRepo(`${GITHUB}#discussion`), 'github.com/kikobeats/dotfiles')
  assert.equal(pullRequestRepo(`${GITLAB}/diffs`), 'gitlab.com/microlink/api')
})

test('ssh, scp-style and https remotes name the same repo as the url', () => {
  assert.equal(remoteRepo('git@github.com:Kikobeats/dotfiles.git\n'), pullRequestRepo(GITHUB))
  assert.equal(remoteRepo('https://gitlab.com/microlink/api.git'), pullRequestRepo(GITLAB))
  assert.equal(remoteRepo('ssh://git@gitlab.com/microlink/api'), pullRequestRepo(GITLAB))
  assert.notEqual(remoteRepo('git@gitlab.com:microlink/api.git'), pullRequestRepo(GITHUB))
})

test('the forge decides whether gh or glab reads the pull request', () => {
  assert.equal(forgeOf('github.com/kikobeats/dotfiles'), 'github')
  assert.equal(forgeOf('gitlab.com/microlink/api'), 'gitlab')
  assert.equal(forgeOf('bitbucket.org/x/y'), null)
  assert.equal(forgeOf(null), null)
})

test('a number or branch is passed to gh or glab, a url is checked against the checkout', () => {
  assert.equal(isPullRequestUrl(GITLAB), true)
  assert.equal(isPullRequestUrl('2097'), false)
})

test('the review is the prompt typed by hand, in a terminal tab of the chosen agent that leaves the focus where it was', () => {
  assert.equal(reviewPrompt(GITLAB), `/microlink-loop-review ${GITLAB}`)
  for (const [agent, orcaAgent] of [['grok', 'grok'], ['gemini', 'antigravity']]) {
    assert.deepEqual(launchArgs({ agent, url: GITLAB, tree: '/t' }), [
      'agent', 'launch', '--agent', orcaAgent, '--worktree', 'path:/t',
      '--prompt', `/microlink-loop-review ${GITLAB}`, '--surface', 'terminal', '--json'
    ])
  }
})

test('a claude review runs on sonnet at medium effort whatever /model last saved as the default', () => {
  assert.deepEqual(launchArgs({ agent: 'claude', url: GITLAB, tree: '/t' }), [
    'agent', 'launch', '--agent', 'claude', '--worktree', 'path:/t',
    '--prompt', `/microlink-loop-review ${GITLAB}`, '--model', 'sonnet', '--effort', 'medium', '--surface', 'terminal', '--json'
  ])
  const nextToCaller = launchArgs({ agent: 'claude', url: GITLAB, tree: '/t', caller: 'c', shell: '/bin/zsh' })
  assert.equal(
    nextToCaller[nextToCaller.indexOf('--command') + 1],
    `cd '/t' && claude --dangerously-skip-permissions --model sonnet --effort medium -- '/microlink-loop-review ${GITLAB}'`
  )
})

test('launched next to the caller, gemini trusts the review folder for that session only, symlink and realpath included', t => {
  const base = mkdtempSync(join(tmpdir(), 'review-lib-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const target = join(base, "it's here")
  const link = join(base, 'link')
  mkdirSync(target)
  symlinkSync(target, link)
  const realTarget = realpathSync(target)

  const direct = launchArgs({ agent: 'gemini', url: GITHUB, tree: realTarget, caller: 'c', shell: '/bin/zsh' })
  const directSettings = JSON.stringify({ trustedWorkspaces: [realTarget] }).replace(/'/g, `'"'"'`)
  assert.equal(
    direct[direct.indexOf('--command') + 1],
    `cd '${realTarget.replace(/'/g, `'"'"'`)}' && agy --dangerously-skip-permissions --settings '${directSettings}' --prompt-interactive '/microlink-loop-review ${GITHUB}'`
  )

  const viaLink = launchArgs({ agent: 'gemini', url: GITHUB, tree: link, caller: 'c', shell: '/opt/homebrew/bin/fish' })
  const linkSettings = JSON.stringify({ trustedWorkspaces: [link, realTarget] }).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  assert.equal(
    viaLink[viaLink.indexOf('--command') + 1],
    `cd '${link}' && agy --dangerously-skip-permissions --settings '${linkSettings}' --prompt-interactive '/microlink-loop-review ${GITHUB}'`
  )

  const synthetic = launchArgs({ agent: 'gemini', url: GITHUB, tree: '/no/such/tree', caller: 'c', shell: '/bin/zsh' })
  assert.ok(
    synthetic[synthetic.indexOf('--command') + 1].includes(`--settings '{"trustedWorkspaces":["/no/such/tree"]}'`),
    synthetic[synthetic.indexOf('--command') + 1]
  )
})

test('only grok trusts the review folder before launch, without starting a session', () => {
  assert.deepEqual(folderTrustArgs({ agent: 'grok', tree: '/t' }), ['--trust', '--cwd', '/t', 'models'])
  assert.equal(folderTrustArgs({ agent: 'claude', tree: '/t' }), null)
  assert.equal(folderTrustArgs({ agent: 'gemini', tree: '/t' }), null)
})

test('a review is titled rev: with the repo name and pull request number, on github and gitlab', () => {
  assert.equal(reviewTitle(GITHUB), 'rev: dotfiles#27')
  assert.equal(reviewTitle(GITLAB), 'rev: api#2097')
  assert.equal(reviewTitle('https://gitlab.com/group/sub/project/-/merge_requests/1'), 'rev: project#1')
  assert.deepEqual(renameTabArgs({ handle: 'term_1', title: 'rev: api#2097' }), ['terminal', 'rename', '--terminal', 'term_1', '--title', 'rev: api#2097', '--json'])
  assert.deepEqual(closeTabArgs({ handle: 'term_1' }), ['terminal', 'close', '--terminal', 'term_1', '--json'])
  assert.deepEqual(nameWorkspaceArgs({ tree: '/trees/review-2097', title: 'rev: api#2097' }), ['worktree', 'set', '--worktree', 'path:/trees/review-2097', '--display-name', 'rev: api#2097', '--json'])
})
