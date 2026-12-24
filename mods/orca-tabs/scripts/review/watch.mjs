import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { removeReviewTree, tabStateOf, watchReview } from './finish.mjs'
import { closeTabArgs, forgeOf, idleArgs, listTabsArgs, pullRequestNumber, pullRequestRepo, removeTreeArgs, showTabArgs } from './lib.mjs'
import { claimHasHandle } from './registry.mjs'
import { gitOr, orcaOr, pullRequest, run } from './review.mjs'

const POLL_MS = Number(process.env.ORCA_TABS_WATCH_POLL_MS) || 60_000
const REMOVE_TREE_TIMEOUT_MS = 10 * 60 * 1000
const WATCH_MS = 7 * 24 * 60 * 60 * 1000

const { url, handle, tree, main, claim, stateDir } = JSON.parse(process.argv[2])

const readPull = () => {
  try {
    return pullRequest({ forge: forgeOf(pullRequestRepo(url)), target: url, tree: main })
  } catch {
    return null
  }
}

const pruneLoopReviewTree = () => {
  try {
    return run('loop-review-prune', ['--pr', url], main).split('\n').at(-1)
  } catch (error) {
    return `loop-review-prune failed: ${error.message.split('\n')[0]}`
  }
}

const cleanUp = pr => {
  const removed = existsSync(tree)
    ? removeReviewTree({
      tree,
      main,
      number: pullRequestNumber(url),
      handle,
      pr,
      git: gitOr,
      listTabs: () => orcaOr(listTabsArgs()),
      removeTree: () => orcaOr(removeTreeArgs({ tree }), { timeout: REMOVE_TREE_TIMEOUT_MS })
    })
    : `${tree} was already gone`
  return `${removed}; ${pruneLoopReviewTree()}`
}

const outcome = await watchReview({
  checks: Math.ceil(WATCH_MS / POLL_MS),
  pause: () => sleep(POLL_MS),
  ownsClaim: () => claimHasHandle(claim.path, { token: claim.token, handle }),
  tabState: () => tabStateOf(orcaOr(showTabArgs({ handle }))),
  isIdle: () => orcaOr(idleArgs({ handle })).ok,
  pull: readPull,
  closeTab: () => orcaOr(closeTabArgs({ handle })).ok,
  cleanUp
})

if (outcome) appendFileSync(join(stateDir, 'finished.log'), `${new Date().toISOString()} ${url} ${handle}: ${outcome}\n`)
