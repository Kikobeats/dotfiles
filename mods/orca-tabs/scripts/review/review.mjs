import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'

import { AGENTS, callerTabArgs, closeTabArgs, createTreeArgs, folderTrustArgs, forgeOf, isPullRequestUrl, isSameInAnyCase, launchArgs, launchedHandle, listTabsArgs, nameWorkspaceArgs, oneLine, orcaReason, pullRequestNumber, pullRequestRepo, remoteRepo, renameTabArgs, reviewPrompt, reviewTitle, sameRefOn, showTabArgs } from './lib.mjs'
import { markReviewTree, treeUsing } from './finish.mjs'
import { recordParent } from '../parent.mjs'
import { claimHasHandle, claimReview, recordHandle, releaseClaim } from './registry.mjs'
import { targetOf } from './target.mjs'

const COMMAND_OPTIONS = {
  encoding: 'utf8',
  timeout: 60_000,
  maxBuffer: 64 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'pipe']
}
const MAX_WORKTREES = '10000'
const RECORD_TRIES = 5
const RECORD_RETRY_PAUSE_MS = 20
const SHELL_START_MS = 5_000
const retryPause = new Int32Array(new SharedArrayBuffer(4))
const pauseBetweenRecords = ms => Atomics.wait(retryPause, 0, 0, ms)

export const run = (cmd, args, cwd, options) => execFileSync(cmd, args, { ...COMMAND_OPTIONS, ...options, cwd }).trim()

const fail = message => {
  console.log(`review: ${oneLine(message)}`)
  process.exit(1)
}

const parseJson = text => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const firstReason = text =>
  typeof text === 'string' ? text.split('\n').map(line => line.trim()).find(line => line && line !== 'ERROR') : undefined

export const failureLine = error => {
  const timeout = error.code === 'ETIMEDOUT' ? error.message : null
  const sources = [timeout, parseJson(error.stdout)?.error?.message, error.stderr, error.message]
  return sources.map(firstReason).find(Boolean) ?? String(error)
}

const attempt = (fn, message) => {
  try {
    return fn()
  } catch (error) {
    fail(`${message}: ${failureLine(error)}`)
  }
}

const isOrcaReply = reply => typeof reply?.ok === 'boolean'

export const readOrca = (runCommand, args) => {
  let reply
  try {
    reply = parseJson(runCommand('orca', args))
  } catch (error) {
    reply = parseJson(error.stdout)
    if (!isOrcaReply(reply)) throw error
  }
  if (!isOrcaReply(reply)) throw new Error('unexpected reply from orca')
  return reply
}

const readPullRequest = (runCommand, cmd, args, tree) => {
  const reply = parseJson(runCommand(cmd, args, tree))
  if (!reply?.state || !(reply.url ?? reply.web_url)) throw new Error(`unexpected reply from ${cmd}`)
  return reply
}

export const pullRequest = ({ forge, target, tree, runCommand = run }) => {
  if (forge === 'github') {
    const fields = 'url,state,headRefName,headRefOid,isCrossRepository'
    const pr = readPullRequest(runCommand, 'gh', ['pr', 'view', ...(target ? [target] : []), '--json', fields], tree)
    return {
      url: pr.url,
      open: pr.state === 'OPEN',
      merged: pr.state === 'MERGED',
      head: pr.headRefOid,
      branch: pr.isCrossRepository ? null : pr.headRefName
    }
  }
  const mr = readPullRequest(runCommand, 'glab', ['mr', 'view', ...(target ? [target] : []), '--output', 'json'], tree)
  const isFork = mr.source_project_id !== mr.target_project_id
  return {
    url: mr.web_url,
    open: mr.state === 'opened',
    merging: mr.state === 'locked',
    merged: mr.state === 'merged',
    head: mr.sha,
    branch: isFork ? null : mr.source_branch
  }
}

const originOfTree = tree => {
  try {
    return run('git', ['remote', 'get-url', 'origin'], tree)
  } catch {
    return null
  }
}

export const openTrees = ({ repo, list, originOf = originOfTree }) => {
  const reply = list()
  if (!reply.ok) throw new Error(orcaReason(reply))
  if (reply.result.truncated) throw new Error('Orca returned only part of the list')
  return reply.result.worktrees.filter(
    ({ path, hostId, isArchived, isBare }) =>
      hostId === 'local' && !isArchived && !isBare && remoteRepo(originOf(path) ?? '') === repo
  )
}

const treeForBranch = (trees, branch) =>
  trees.find(tree => branch && tree.branch === `refs/heads/${branch}`) ??
  trees.find(tree => tree.isMainWorktree) ??
  trees[0]

const onBranch = (trees, branch) => trees.find(tree => tree.branch === `refs/heads/${branch}`)

const branchTree = ({ branch, currentBranch, tree, elsewhere, repo, trees, heldBy, worktree, create, forge, url, remote }) => {
  if (!elsewhere && currentBranch === branch) return { ok: true, path: tree }
  const found = onBranch(elsewhere ?? trees(repo), branch)
  if (found) return { ok: true, path: found.path }
  const home = elsewhere ? elsewhere[0].path : tree
  const holder = heldBy(branch, home)
  if (holder && worktree(holder).ok) return { ok: true, path: holder }
  return create({ forge, url, branch, remote, tree: home })
}

export const startReview = ({ agent, caller = null, exists = () => true, target = null, tree, currentBranch = null, origin, remotes = [], remoteOf = () => 'origin', pull, worktree, trees, heldBy = () => null, create, launch, renameTab = () => ({ ok: true }), nameWorkspace = () => ({ ok: true }), watch = () => {}, prepare = () => null, claim = () => ({ ok: true }), record = () => {}, release = () => {}, closeTab = () => ({ ok: true }), tabsIn = () => ({ ok: true }), now = Date.now, pause = pauseBetweenRecords }) => {
  const originRepo = remoteRepo(origin ?? '')
  const have = [origin, ...remotes].map(remote => remoteRepo(remote ?? ''))
  const requested = target && isPullRequestUrl(target) ? pullRequestRepo(target) : null
  const elsewhere = requested && !have.includes(requested) ? trees(requested) : null
  if (elsewhere?.length === 0) {
    return { ok: false, message: `${target} belongs to ${requested}, which is not open in Orca` }
  }
  const repo = requested ?? originRepo
  const forge = forgeOf(repo)
  if (!forge) return { ok: false, message: `${repo ?? 'origin'} is neither GitHub nor GitLab` }
  const { url, open, branch } = pull({ forge, target, tree: elsewhere ? elsewhere[0].path : tree })
  if (!open) return { ok: false, message: `${url} is not open` }
  const resolved = pullRequestRepo(url)
  const remoteRepos = elsewhere ? [requested] : have.filter(Boolean)
  if (branch && resolved && !remoteRepos.includes(resolved)) {
    return { ok: false, message: `${url} is in ${resolved}, which no remote of the checkout is (${remoteRepos.join(', ')}): add it as a remote, or fix the one that moved with git remote set-url` }
  }
  const prRepo = resolved ?? repo
  const picked = branch
    ? branchTree({ branch, currentBranch, tree, elsewhere, repo: prRepo, trees, heldBy, worktree, create, forge, url, remote: elsewhere ? 'origin' : remoteOf(prRepo) })
    : { ok: true, path: elsewhere ? treeForBranch(elsewhere, branch).path : tree }
  if (!picked.ok) return picked
  const reviewTree = picked.path
  const spare = picked.created ? { startedBy: now() + SHELL_START_MS, before: tabsIn(reviewTree) } : null
  if (!exists(reviewTree)) return { ok: false, message: `${reviewTree} no longer exists: run git worktree prune in its repository` }
  const known = worktree(reviewTree)
  if (known.error?.code === 'selector_not_found') return { ok: false, message: `${reviewTree} is not open in Orca` }
  if (!known.ok) return { ok: false, message: `cannot reach Orca: ${orcaReason(known)}` }
  const unprepared = prepare({ agent, tree: reviewTree })
  if (unprepared) return { ok: false, message: unprepared }
  const claimed = claim(url)
  if (!claimed.ok) return { ok: false, message: alreadyReviewing(url, claimed.handle) }
  const releaseSafely = () => {
    try {
      return release(claimed)
    } catch {
      return false
    }
  }
  const host = caller && known.result?.worktree?.id !== caller ? caller : null
  const reply = launch({ agent, url, tree: reviewTree, ...(host && { caller: host }) })
  if (!reply.ok) {
    const released = releaseSafely()
    const stuck = released === false ? '. The claim could not be released: try again in 2 minutes.' : ''
    return { ok: false, message: `orca cannot open the review tab: ${orcaReason(reply)}${stuck}` }
  }
  const handle = launchedHandle(reply)
  let recorded = false
  let unreadable = false
  const wrote = () => {
    try {
      return record({ ...claimed, url, handle }) !== false
    } catch {
      const published = claimHasHandle(claimed.path, { token: claimed.token, handle })
      unreadable = published === null
      return published === true
    }
  }
  if (handle) {
    for (let attempt = 0; attempt < RECORD_TRIES && !recorded; attempt++) {
      recorded = wrote()
      if (!recorded && attempt + 1 < RECORD_TRIES) pause(RECORD_RETRY_PAUSE_MS)
    }
    if (!recorded) {
      if (unreadable) {
        return { ok: false, message: `a review of ${url} opened in ${handle}, but its claim could not be read: close it with orca terminal close --terminal ${handle}` }
      }
      const closed = closeTab({ handle })
      if (!closed.ok) recorded = wrote()
      if (!recorded) {
        if (!closed.ok) {
          const why = unreadable ? 'could not be read' : 'was not recorded'
          return { ok: false, message: `a review of ${url} opened in ${handle}, but its claim ${why}: close it with orca terminal close --terminal ${handle}` }
        }
        const released = releaseSafely()
        const stuck = released === false ? ' Try again in 2 minutes.' : ''
        return { ok: false, message: `a review of ${url} opened in ${handle}, but its claim was not recorded, so that tab was closed.${stuck}` }
      }
    }
  }
  if (recorded) watch({ url, handle, tree: reviewTree, claim: claimed })
  const unclosed = recorded && spare ? closeSpareShells({ ...spare, after: tabsIn(reviewTree), closeTab }) : ''
  const unlabeled = labelReview({ url, handle, tree: picked.created ? reviewTree : null, renameTab, nameWorkspace })
  const place = reply.result?.terminal ? `in your workspace, working in ${reviewTree}` : `in ${reviewTree}`
  return { ok: true, message: `Started ${reviewPrompt(url)} in a ${agent} tab in Orca, ${place}.${unlabeled}${unclosed}` }
}

const terminalsOf = reply => reply.result?.terminals ?? []

const closeSpareShells = ({ before, after, startedBy, closeTab }) => {
  const handles = terminalsOf(before).map(tab => tab.handle)
  const closes = terminalsOf(after)
    .filter(({ handle, lastOutputAt }) => handles.includes(handle) && lastOutputAt <= startedBy)
    .map(({ handle }) => closeTab({ handle }))
  const failures = [before, after, ...closes].filter(reply => !reply.ok)
  return failures.length ? ` Its empty shell tab stayed open: ${failures.map(reply => oneLine(String(orcaReason(reply)))).join('; ')}.` : ''
}

const alreadyReviewing = (url, handle) =>
  handle
    ? `a review of ${url} is already running in ${handle}: let it finish, or close it with orca terminal close --terminal ${handle}`
    : `a review of ${url} is starting: wait for its tab, or try again in 2 minutes`

const labelReview = ({ url, handle, tree, renameTab, nameWorkspace }) => {
  const title = reviewTitle(url)
  const failures = [
    handle ? renameTab({ handle, title }) : { ok: false, error: { message: 'Orca did not return the tab handle' } },
    ...(tree ? [nameWorkspace({ tree, title })] : [])
  ].filter(reply => !reply.ok)
  return failures.length ? ` It is not labeled ${title}: ${failures.map(reply => oneLine(String(orcaReason(reply)))).join('; ')}.` : ''
}

export const gitOr = (args, cwd) => {
  try {
    return run('git', args, cwd)
  } catch {
    return null
  }
}

const worktreeBlocks = porcelain =>
  porcelain
    .split('\n\n')
    .filter(Boolean)
    .map(block => block.split('\n'))

export const holderOf = (porcelain, branch) =>
  worktreeBlocks(porcelain)
    .find(lines => lines.includes(`branch refs/heads/${branch}`))?.[0]
    ?.replace(/^worktree /, '') ?? null

export const mainTreeOf = porcelain => worktreeBlocks(porcelain)[0]?.[0]?.replace(/^worktree /, '') ?? null

export const mainTreeFor = (tree, git = gitOr) => mainTreeOf(git(['worktree', 'list', '--porcelain'], tree) ?? '') ?? tree

export const syncBranch = ({ branch, remote = 'origin', tree, git = gitOr }) => {
  const listed = git(['worktree', 'list', '--porcelain'], tree)
  if (listed === null) return { ok: false, message: `cannot list the worktrees of ${tree}` }
  const holder = holderOf(listed, branch)
  if (holder) return { ok: false, message: `${branch} is checked out in ${holder}, which is not an open Orca worktree: remove that worktree or open it in Orca` }
  const isSameRef = sameRefOn({ tree, git })
  const namesake = treeUsing({ porcelain: listed, tree, ref: `refs/heads/${branch}`, isSameRef, git })
  if (namesake === undefined) return { ok: false, message: `cannot list the worktrees of ${tree}` }
  if (namesake) return { ok: false, message: `${branch} is checked out in ${namesake} under another case, which can be the same branch on this disk: switch that worktree to another branch, or finish its rebase or bisect` }
  const tracking = `refs/remotes/${remote}/${branch}`
  const fetched = git(['fetch', '-q', remote, `+refs/heads/${branch}:${tracking}`], tree)
  const tip = fetched === null ? null : git(['rev-parse', tracking], tree)
  if (!tip) return { ok: false, message: `cannot fetch ${branch} from ${remote}` }
  const heads = git(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads'], tree)
  if (heads === null) return { ok: false, message: `cannot list the local branches of ${tree}` }
  const diverged = heads
    .split('\n')
    .map(line => line.split(' '))
    .find(([sha, ref]) => ref && isSameRef(ref, `refs/heads/${branch}`) && git(['merge-base', '--is-ancestor', sha, tip], tree) === null)
  if (diverged) {
    const name = diverged[1].slice('refs/heads/'.length)
    return { ok: false, message: `local ${name} has commits ${remote} does not (unpushed work, or a copy from before a force push): push it, or delete it with git branch -D ${name}` }
  }
  const local = git(['rev-parse', '-q', '--verify', `refs/heads/${branch}`], tree)
  if (!local || local === tip) return { ok: true, tip }
  if (git(['fetch', '-q', remote, `refs/heads/${branch}:refs/heads/${branch}`], tree) === null) {
    return { ok: false, message: `cannot move local ${branch} up to ${remote}: it changed or was checked out meanwhile` }
  }
  return { ok: true, tip }
}

const refsOf = ({ git, tree, remote }) => {
  const listed = git(['for-each-ref', '--format=%(refname)', 'refs/heads', `refs/remotes/${remote}`], tree)
  return listed === null ? null : new Set(listed.split('\n').filter(Boolean))
}

const isStoredInAnotherCase = (refs, wanted) =>
  !refs.has(wanted) && [...refs].some(ref => isSameInAnyCase(ref, wanted))

const switchTo = ({ branch, created, git }) => {
  const switched = git(['switch', '-q', '--no-track', '-c', branch], created.path) ?? git(['switch', '-q', branch], created.path)
  if (switched === null) return created
  git(['branch', '-q', '-D', created.branch.replace('refs/heads/', '')], created.path)
  return { ...created, branch: `refs/heads/${branch}` }
}

const undoRenamed = ({ created, existed, orcaCall }) => {
  const removeBranch = created.branch && !existed.has(created.branch)
  const reply = orcaCall(['worktree', 'rm', '--worktree', `path:${created.path}`, ...(removeBranch ? ['--delete-branch'] : []), '--json'])
  return reply.ok ? 'it was removed' : `remove it by hand: ${orcaReason(reply)}`
}

export const createTree = ({ forge, url, branch, remote = 'origin', tree, caller = null, git = gitOr, mark = markReviewTree, orcaCall }) => {
  const synced = syncBranch({ branch, remote, tree, git })
  if (!synced.ok) return synced
  const repoRoot = mainTreeOf(git(['worktree', 'list', '--porcelain'], tree) ?? '')
  if (!repoRoot) return { ok: false, message: `cannot find the repository of ${tree}` }
  const existed = refsOf({ git, tree, remote })
  if (!existed) return { ok: false, message: `cannot list the local branches of ${tree}` }
  const number = pullRequestNumber(url)
  const isUnusable = [`refs/remotes/${remote}/${branch}`, `refs/heads/${branch}`].some(ref => isStoredInAnotherCase(existed, ref))
  const start = isUnusable ? { base: synced.tip, branch: `review-${number}-${synced.tip}` } : { branch }
  const reply = orcaCall(createTreeArgs({ repoRoot, remote, forge, number, caller, ...start }))
  if (!reply.ok) return { ok: false, message: `cannot create a worktree for ${branch}: ${orcaReason(reply)}` }
  const made = reply.result?.worktree
  if (!made?.path) return { ok: false, message: `Orca created a worktree for ${branch} but did not say where` }
  const created = isUnusable ? switchTo({ branch, created: made, git }) : made
  if (created.branch !== `refs/heads/${branch}`) {
    return { ok: false, message: `Orca put the worktree for ${branch} on ${created.branch} instead, ${undoRenamed({ created, existed, orcaCall })}` }
  }
  const tracking = [['remote', remote], ['merge', `refs/heads/${branch}`]]
  const tracks = tracking.every(([key, value]) => git(['config', `branch.${branch}.${key}`, value], created.path) !== null)
  if (!tracks) return { ok: false, message: `${created.path} is on ${branch} but cannot track ${remote}/${branch}` }
  mark({ tree: created.path, git })
  return { ok: true, path: created.path, created: true }
}

const orca = (failure, args) => attempt(() => readOrca(run, args), failure)

export const orcaOr = (args, options) => {
  try {
    return readOrca((cmd, words) => run(cmd, words, undefined, options), args)
  } catch (error) {
    return { ok: false, error: { message: failureLine(error) } }
  }
}

const STATE_DIR = process.env.ORCA_TABS_STATE_DIR || join(homedir(), '.cache', 'orca-tabs')

export const isTerminalAlive = reply => Boolean(reply.ok && reply.result?.terminal?.connected && !reply.result.terminal.orphaned)

const trustFolder = spec => {
  const args = folderTrustArgs(spec)
  if (!args) return null
  try {
    run(spec.agent, args)
    return null
  } catch (error) {
    return `${spec.agent} cannot trust ${spec.tree}: ${failureLine(error)}`
  }
}

const CALLER_VARIABLES = ['ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'ORCA_TAB_ID', 'ORCA_WORKTREE_ID', 'ORCA_WORKSPACE_ID', 'ORCA_AGENT_PANE']

export const withoutCaller = env => Object.fromEntries(Object.entries(env).filter(([name]) => !CALLER_VARIABLES.includes(name)))

export const launchReview = ({ spec, shell, orcaCall }) => {
  const beside = spec.caller ? orcaCall(callerTabArgs({ ...spec, shell })) : null
  const isCallerGone = beside?.error?.code === 'selector_not_found'
  return beside && !isCallerGone ? beside : orcaCall(launchArgs(spec))
}

const watchUntilFinished = ({ url, handle, tree, claim }) => {
  if (process.env.ORCA_TABS_WATCH === 'off') return
  const main = mainTreeFor(tree)
  const spec = JSON.stringify({ url, handle, tree, main, claim, stateDir: STATE_DIR })
  const watcher = spawn(process.execPath, [join(import.meta.dirname, 'watch.mjs'), spec], { cwd: homedir(), env: withoutCaller(process.env), detached: true, stdio: 'ignore' })
  watcher.on('error', error => console.error(`review: the tab will not close by itself: ${error.message}`))
  watcher.unref()
}

export const main = agent => {
  if (!AGENTS.includes(agent)) fail(`unknown agent ${agent}, use ${AGENTS.join(' or ')}`)
  const parsed = targetOf(process.argv)
  if (!parsed.ok) fail(parsed.message)
  const { target } = parsed
  const tree = attempt(() => run('git', ['rev-parse', '--show-toplevel']), 'not in a git checkout')
  const names = attempt(() => run('git', ['remote'], tree), 'no origin remote').split('\n').filter(Boolean)
  if (!names.includes('origin')) fail('no origin remote')
  const origin = attempt(() => run('git', ['remote', 'get-url', 'origin'], tree), 'no origin remote')
  const others = names
    .filter(name => name !== 'origin')
    .map(name => ({ name, url: attempt(() => run('git', ['remote', 'get-url', name], tree), `cannot read remote ${name}`) }))
  const remotes = others.map(remote => remote.url)
  const remoteOf = repo => (remoteRepo(origin) === repo ? 'origin' : others.find(remote => remoteRepo(remote.url) === repo)?.name ?? 'origin')
  const currentBranch = attempt(() => run('git', ['branch', '--show-current'], tree), 'cannot read the branch') || null
  const caller = process.env.ORCA_WORKTREE_ID || null
  const result = startReview({
    agent,
    caller,
    exists: existsSync,
    target,
    tree,
    currentBranch,
    origin,
    remotes,
    remoteOf,
    heldBy: (branch, cwd) => holderOf(gitOr(['worktree', 'list', '--porcelain'], cwd) ?? '', branch),
    pull: spec => attempt(() => pullRequest(spec), 'cannot read the pull request'),
    worktree: dir => orca('cannot reach Orca', ['worktree', 'show', '--worktree', `path:${dir}`, '--json']),
    trees: repo =>
      attempt(() => openTrees({ repo, list: () => readOrca(run, ['worktree', 'list', '--limit', MAX_WORKTREES, '--json']) }), 'cannot list Orca worktrees'),
    create: spec => createTree({ ...spec, caller, orcaCall: args => attempt(() => readOrca(run, args), 'cannot create a worktree') }),
    prepare: trustFolder,
    launch: spec => {
      const reply = launchReview({ spec, shell: userInfo().shell, orcaCall: orcaOr })
      recordParent(launchedHandle(reply))
      return reply
    },
    claim: url =>
      attempt(
        () =>
          claimReview({
            dir: join(STATE_DIR, 'reviews'),
            url,
            isAlive: handle => isTerminalAlive(orcaOr(showTabArgs({ handle })))
          }),
        'cannot claim the review'
      ),
    watch: watchUntilFinished,
    record: recordHandle,
    release: releaseClaim,
    renameTab: spec => orcaOr(renameTabArgs(spec)),
    closeTab: spec => orcaOr(closeTabArgs(spec)),
    tabsIn: tree => orcaOr(listTabsArgs({ tree })),
    nameWorkspace: spec => orcaOr(nameWorkspaceArgs(spec))
  })
  if (!result.ok) fail(result.message)
  console.log(result.message)
}
