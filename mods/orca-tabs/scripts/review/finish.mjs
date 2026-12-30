import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import { orcaReason } from './lib.mjs'

const IDLE_CHECKS_TO_CLOSE = 2
const CLEANUP_TRIES = 10
const RELEASE_TRIES = 5
const MARKER = 'orca-tabs-review'
const POLL_MS = 60_000
const WATCH_MS = 7 * 24 * 60 * 60 * 1000
const LSOF_PARTIAL_EXIT = 1
const IDLE_SHELL = /^-?(\S*\/)?(fish|zsh|bash|sh|dash)( (-[li]+|--login|--interactive))*$/
const ORCA_FISH = /^-?(\S*\/)?fish( -[li]+)* -C function __orca_/
const ORCA_BASH = /^-?(\S*\/)?bash( -[li]+)* --rcfile .*\/shell-ready\/bash\/rcfile( -[li]+)*$/
const PRUNE_DONE = /^(no loop-review trees|removed \d+, kept \d+, skipped 0$)/
const LEFT_OPEN = 'left the tab open on another branch'

const settled = message => ({ settled: true, message })
const retry = message => ({ settled: false, message })

export const watchTimings = env => {
  const pollMs = Number(env.ORCA_TABS_WATCH_POLL_MS) || POLL_MS
  return { pollMs, checks: Math.ceil((Number(env.ORCA_TABS_WATCH_MS) || WATCH_MS) / pollMs) }
}

const listingOf = list => {
  try {
    return list()
  } catch (error) {
    return error.status === LSOF_PARTIAL_EXIT ? (error.stdout ?? '') : null
  }
}

export const openPathsOf = (tree, lsof) => {
  const folders = listingOf(() => lsof(['-a', '-d', 'cwd', '-Fpcn']))
  const files = listingOf(() => lsof(['-Fpcn', '+D', realpathSync.native(tree)]))
  return folders && files !== null ? `${folders}\n${files}` : null
}

const groupRun = (command, args, { cwd, timeoutMs }) =>
  new Promise(resolve => {
    const child = spawn(command, args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const timer = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), timeoutMs)
    let output = ''
    const finish = result => {
      clearTimeout(timer)
      resolve(result)
    }
    child.stdout.on('data', chunk => (output += chunk))
    child.on('error', error => finish({ error }))
    child.on('close', code => finish({ code, output }))
  })

export const lastLineOf = async (command, args, options) => {
  const { error, output } = await groupRun(command, args, options)
  if (error) return `${command} did not run: ${error.message}`
  return output.trim().split('\n').at(-1) || `${command} said nothing`
}

export const linesOf = async (command, args, options) => {
  const { code, output } = await groupRun(command, args, options)
  return code === 0 ? output.split('\n').filter(Boolean) : null
}

const cleanedOr = async (cleanUp, pr) => {
  try {
    return await cleanUp(pr)
  } catch (error) {
    return retry(`the cleanup failed: ${error.message}`)
  }
}

export const isOnAnotherBranch = ({ tree, pr, git }) => {
  const current = git(['branch', '--show-current'], tree)
  return Boolean(current && pr.branch && current.toLowerCase() !== pr.branch.toLowerCase())
}

export const watchReview = async ({ checks, pause, ownsClaim, tabState, isIdle, pull, movedOn, closeTab, releaseTab, cleanUp }) => {
  let idleChecks = 0
  let cleanups = 0
  let tabOutcome = 'the tab was already closed'
  const readTab = () => (tabOutcome === LEFT_OPEN ? 'left' : tabState())
  const finish = async outcome => {
    if (tabOutcome !== LEFT_OPEN) return outcome
    for (let attempt = 1; attempt <= RELEASE_TRIES; attempt++) {
      if (releaseTab()) return outcome
      if (attempt < RELEASE_TRIES) await pause()
    }
    return [outcome, 'its review claim was not released'].filter(Boolean).join('; ')
  }
  for (let check = 0; check < checks; check++) {
    await pause()
    const owned = ownsClaim()
    if (owned === false) return null
    const tab = owned ? readTab() : 'unknown'
    if (tab === 'unknown') {
      idleChecks = 0
      continue
    }
    if (tab === 'open') {
      idleChecks = isIdle() ? idleChecks + 1 : 0
      if (idleChecks < IDLE_CHECKS_TO_CLOSE) continue
    }
    const pr = pull()
    if (pr?.open && tabOutcome === LEFT_OPEN) return finish(`${tabOutcome}; the pull request was reopened`)
    if (!pr || pr.open || pr.merging) continue
    if (tab === 'open') {
      if (movedOn(pr)) tabOutcome = LEFT_OPEN
      else if (closeTab()) tabOutcome = 'closed the tab'
      else continue
    }
    if (!ownsClaim()) continue
    const cleaned = await cleanedOr(cleanUp, pr)
    if (cleaned.settled || ++cleanups === CLEANUP_TRIES) {
      return finish(`${tabOutcome}; ${cleaned.message}`)
    }
  }
  return finish(null)
}

export const tabStateOf = reply => {
  if (reply.ok) return reply.result?.terminal?.connected && !reply.result.terminal.orphaned ? 'open' : 'gone'
  return reply.error?.code === 'terminal_handle_stale' ? 'gone' : 'unknown'
}

export const isIdleReply = reply => reply.ok && reply.result?.wait?.satisfied === true

const markerOf = ({ tree, git }) => {
  const gitDir = git(['rev-parse', '--path-format=absolute', '--git-dir'], tree)
  return gitDir && join(gitDir, MARKER)
}

export const markReviewTree = ({ tree, git }) => {
  try {
    writeFileSync(markerOf({ tree, git }), '')
  } catch (error) {
    console.error(`review: ${tree} will not be removed by itself: ${error.message}`)
  }
}

const isReviewTree = spec => {
  const marker = markerOf(spec)
  return Boolean(marker && existsSync(marker))
}

const SHELLS = new Set(['fish', 'zsh', 'bash', 'sh', 'dash', 'login'])

const isIdleArgs = args => [IDLE_SHELL, ORCA_FISH, ORCA_BASH].some(shape => shape.test(args))

const isIdleShell = ({ command, pid, argsOf }) => SHELLS.has(command) && (command === 'login' || isIdleArgs(argsOf(pid)))

export const programIn = (tree, openPaths, argsOf) => {
  const root = realpathSync.native(tree)
  let pid
  let command
  for (const line of openPaths.split('\n')) {
    if (line[0] === 'p') pid = line.slice(1)
    if (line[0] === 'c') command = line.slice(1)
    if (line[0] !== 'n') continue
    const path = line.slice(1)
    if (path !== root && !path.startsWith(`${root}/`)) continue
    if (!isIdleShell({ command, pid, argsOf })) return command
  }
  return null
}

const realPathOf = path => {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

const isChatIn = tree => ({ kind, worktreeId = '' }) => kind !== 'terminal' && realPathOf(worktreeId.replace(/^.*?::/, '')) === realPathOf(tree)

const userOf = ({ tree, openPaths, argsOf, listAgents }) => {
  const paths = openPaths(tree)
  if (!paths) return 'the programs running in it could not be listed'
  const program = programIn(tree, paths, argsOf)
  if (program) return `${program} is running in it`
  const agents = listAgents()
  if (!agents.ok) return `Orca did not list its agents: ${orcaReason(agents)}`
  if (agents.result.truncated) return 'Orca listed only part of its agents'
  return agents.result.agents.some(isChatIn(tree)) ? 'it has an agent chat' : null
}

const hostedReviewIn = ({ tree, listTabs, reviewClaims }) => {
  const claimsBeforeListing = reviewClaims()
  const tabs = listTabs(tree)
  if (!tabs.ok) return `Orca did not list its tabs: ${orcaReason(tabs)}`
  if (tabs.result.truncated) return 'Orca listed only part of its tabs'
  const claims = [...claimsBeforeListing, ...reviewClaims()]
  if (claims.some(claim => !claim.handle)) return 'a review is starting'
  const isReview = ({ handle }) => claims.some(claim => claim.handle === handle)
  return tabs.result.terminals.some(isReview) ? 'one of its tabs is a review' : null
}

const childWorkspaceOf = ({ tree, showTree }) => {
  const shown = showTree(tree)
  if (!shown.ok) return `Orca did not show its workspace: ${orcaReason(shown)}`
  const children = shown.result?.worktree?.childWorktreeIds
  if (!children) return 'Orca did not list its child workspaces'
  return children.length ? 'it has child workspaces' : null
}

const REBUILT = new Set(['node_modules', 'dist', 'build', 'coverage', '.nyc_output', '.next', '.turbo', '.cache', '.eslintcache', '.DS_Store'])
const isRebuilt = path => REBUILT.has(basename(path)) || path.endsWith('.tsbuildinfo')
const HIDDEN_EDIT_FLAG = /^[a-zS]/m

const unsavedFile = ({ tree, git }) => {
  const status = git(['status', '--porcelain', '--ignored', '--untracked-files=normal'], tree)
  const flags = git(['ls-files', '-v'], tree)
  if (status === null || flags === null) return 'its files could not be read'
  const lines = status.split('\n').filter(Boolean)
  if (lines.some(line => !line.startsWith('!!')) || HIDDEN_EDIT_FLAG.test(flags)) return 'it has uncommitted changes'
  const ignored = lines.map(line => line.slice(3)).find(path => !isRebuilt(path))
  return ignored ? `it has the ignored file ${ignored}` : null
}

const HEAD_REF = { github: number => `refs/pull/${number}/head`, gitlab: number => `refs/merge-requests/${number}/head` }

const IN_PROGRESS_BRANCH_FILES = ['rebase-merge/head-name', 'rebase-merge/update-refs', 'rebase-apply/head-name', 'BISECT_START']

const adminDirs = common => {
  const linked = join(common, 'worktrees')
  const names = existsSync(linked) ? readdirSync(linked) : []
  const dirs = names.map(name => join(linked, name)).filter(dir => existsSync(join(dir, 'gitdir')))
  return [
    { dir: common, tree: dirname(common) },
    ...dirs.map(dir => ({ dir, tree: dirname(resolve(dir, readFileSync(join(dir, 'gitdir'), 'utf8').trim())) }))
  ]
}

const inProgressBranches = ({ tree, git }) => {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], tree)
  if (common === null) return null
  return adminDirs(common).flatMap(({ dir, tree }) =>
    IN_PROGRESS_BRANCH_FILES.map(file => join(dir, file))
      .filter(existsSync)
      .flatMap(file => readFileSync(file, 'utf8').split('\n').filter(Boolean))
      .map(line => ({ tree, ref: `refs/heads/${line.replace(/^refs\/heads\//, '')}` }))
  )
}

const checkedOutBranches = porcelain =>
  porcelain.split('\n\n').flatMap(block => {
    const [first, ...lines] = block.split('\n')
    return lines.filter(line => line.startsWith('branch ')).map(line => ({ tree: first.replace(/^worktree /, ''), ref: line.slice('branch '.length) }))
  })

export const treeUsing = ({ porcelain, tree, ref, isSameRef, git }) => {
  const inProgress = inProgressBranches({ tree, git })
  if (inProgress === null) return undefined
  const unseenByGit = inProgress.filter(held => held.ref !== ref)
  return [...checkedOutBranches(porcelain), ...unseenByGit].find(held => isSameRef(held.ref, ref))?.tree ?? null
}

const hasCommit = ({ sha, tree, git }) => git(['cat-file', '-e', `${sha}^{commit}`], tree) !== null

export const fetchHead = ({ tree, forge, number, pr, git }) => {
  if (hasCommit({ sha: pr.head, tree, git })) return true
  const remote = git(['config', `branch.${pr.branch}.remote`], tree) ?? 'origin'
  git(['fetch', '-q', remote, HEAD_REF[forge](number)], tree)
  return hasCommit({ sha: pr.head, tree, git })
}

export const removeReviewTree = ({ tree, main, forge, number, pr, git, openPaths, argsOf, listAgents, listTabs, reviewClaims, showTree, removeTree, onRemove = () => {} }) => {
  const kept = reason => `kept ${tree}: ${reason}`
  if (!isReviewTree({ tree, git })) return settled(kept('the review did not create it'))
  if (!pr.merged) return settled(kept('the pull request was closed without merging'))
  if (git(['branch', '--show-current'], tree) !== pr.branch) return settled(kept('it is not on the branch of the pull request'))
  const unsaved = unsavedFile({ tree, git })
  if (unsaved) return settled(kept(unsaved))
  if (!fetchHead({ tree, forge, number, pr, git })) return retry(kept('the merged commit could not be fetched'))
  const head = git(['rev-parse', 'HEAD'], tree)
  if (git(['merge-base', '--is-ancestor', head, pr.head], tree) === null) return settled(kept('it has commits the pull request does not'))
  const blocker = userOf({ tree, openPaths, argsOf, listAgents }) ?? hostedReviewIn({ tree, listTabs, reviewClaims }) ?? childWorkspaceOf({ tree, showTree })
  if (blocker) return retry(kept(blocker))
  onRemove()
  const reply = removeTree()
  if (!reply.ok) return retry(kept(orcaReason(reply)))
  if (existsSync(tree)) return retry(kept('Orca has not finished removing it'))
  return settled(`removed ${tree}`)
}

export const reviewTreeRemoval = spec => {
  let asked = false
  let final
  const attempt = pr => {
    if (existsSync(spec.tree)) return removeReviewTree({ ...spec, pr, onRemove: () => (asked = true) })
    return settled(asked ? `removed ${spec.tree}` : `${spec.tree} was already gone`)
  }
  return pr => {
    if (final) return final
    const result = attempt(pr)
    if (result.settled && !existsSync(spec.tree)) final = result
    return result
  }
}

const heldCacheTree = ({ tree, git, openPaths, argsOf, listAgents }) => {
  const unsaved = unsavedFile({ tree, git })
  if (unsaved) return settled(`kept ${tree}: ${unsaved}`)
  const user = userOf({ tree, openPaths, argsOf, listAgents })
  return user ? retry(`kept ${tree}: ${user}`) : null
}

export const pruneCacheTree = async ({ list, prune, ...checks }) => {
  const trees = await list()
  if (!trees) return retry('the loop-review trees could not be listed')
  if (!trees.length) return settled('no loop-review tree')
  for (const tree of trees) {
    const held = heldCacheTree({ ...checks, tree })
    if (held) return held
  }
  const line = await prune()
  return PRUNE_DONE.test(line) ? settled(line) : retry(line)
}
