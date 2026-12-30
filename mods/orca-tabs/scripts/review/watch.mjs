import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { mergedBranchRemoval } from './branches.mjs'
import { isIdleReply, isOnAnotherBranch, lastLineOf, linesOf, openPathsOf, pruneCacheTree, reviewTreeRemoval, tabStateOf, watchReview, watchTimings } from './finish.mjs'
import { closeTabArgs, forgeOf, idleArgs, listAgentsArgs, listTabsArgs, pullRequestNumber, pullRequestRepo, removeTreeArgs, showTabArgs, showTreeArgs } from './lib.mjs'
import { claimHasHandle, recordedOrStartingClaims, releaseTab } from './registry.mjs'
import { gitOr, orcaOr, pullRequest, run } from './review.mjs'

const { pollMs, checks } = watchTimings(process.env)
const REMOVE_TIMEOUT_MS = 10 * 60 * 1000

const { url, handle, tree, main, claim, stateDir } = JSON.parse(process.argv[2])
const forge = forgeOf(pullRequestRepo(url))

const readPull = () => {
  try {
    return pullRequest({ forge, target: url, tree: main })
  } catch {
    return null
  }
}

const argsOf = pid => {
  try {
    return run('ps', ['-o', 'args=', '-p', pid])
  } catch {
    return ''
  }
}

const users = {
  git: gitOr,
  openPaths: path => openPathsOf(path, args => run('lsof', args)),
  argsOf,
  listAgents: () => orcaOr(listAgentsArgs())
}

const removeTree = reviewTreeRemoval({
  ...users,
  tree,
  main,
  forge,
  number: pullRequestNumber(url),
  listTabs: path => orcaOr(listTabsArgs({ tree: path })),
  reviewClaims: () => recordedOrStartingClaims(join(stateDir, 'reviews')),
  showTree: path => orcaOr(showTreeArgs({ tree: path })),
  removeTree: () => orcaOr(removeTreeArgs({ tree }), { timeout: REMOVE_TIMEOUT_MS })
})

const ownsClaim = () => claimHasHandle(claim.path, { token: claim.token, handle })

const log = line => appendFileSync(join(stateDir, 'finished.log'), `${new Date().toISOString()} ${url} ${handle}: ${line}\n`)

const removeBranches = mergedBranchRemoval({
  owns: ownsClaim,
  record: log,
  main,
  forge,
  repo: pullRequestRepo(url),
  number: pullRequestNumber(url),
  git: gitOr,
  list: (command, args) => linesOf(command, args, { cwd: main, timeoutMs: REMOVE_TIMEOUT_MS })
})

const cleanUp = async pr => {
  const removal = removeTree(pr)
  const pruneArgs = ['--pr', url]
  const options = { cwd: main, timeoutMs: REMOVE_TIMEOUT_MS }
  const cache = await pruneCacheTree({
    ...users,
    list: () => linesOf('loop-review-prune', [...pruneArgs, '--list'], options),
    prune: () => lastLineOf('loop-review-prune', pruneArgs, options)
  })
  const branches = await removeBranches(pr)
  const outcomes = [removal, cache, branches]
  return { settled: outcomes.every(outcome => outcome.settled), message: outcomes.map(outcome => outcome.message).join('; ') }
}

const outcome = await watchReview({
  checks,
  pause: () => sleep(pollMs),
  ownsClaim,
  tabState: () => tabStateOf(orcaOr(showTabArgs({ handle }))),
  isIdle: () => isIdleReply(orcaOr(idleArgs({ handle }))),
  pull: readPull,
  movedOn: pr => isOnAnotherBranch({ tree, pr, git: gitOr }),
  closeTab: () => orcaOr(closeTabArgs({ handle })).ok,
  releaseTab: () => releaseTab({ ...claim, handle }),
  cleanUp
})

if (outcome) log(outcome)
