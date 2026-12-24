import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { isIdleReply, lastLineOf, openFoldersOf, removeReviewTree, tabStateOf, watchReview, watchTimings } from './finish.mjs'
import { closeTabArgs, forgeOf, idleArgs, listAgentsArgs, pullRequestNumber, pullRequestRepo, removeTreeArgs, showTabArgs } from './lib.mjs'
import { claimHasHandle } from './registry.mjs'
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

const openFolders = () => openFoldersOf(() => run('lsof', ['-a', '-d', 'cwd', '-Fcn']))

const cleanUp = async pr => {
  const removal = existsSync(tree)
    ? removeReviewTree({
      tree,
      main,
      forge,
      number: pullRequestNumber(url),
      pr,
      git: gitOr,
      openFolders,
      listAgents: () => orcaOr(listAgentsArgs()),
      removeTree: () => orcaOr(removeTreeArgs({ tree }), { timeout: REMOVE_TIMEOUT_MS })
    })
    : { settled: true, message: `${tree} was already gone` }
  const pruned = await lastLineOf('loop-review-prune', ['--pr', url], { cwd: main, timeoutMs: REMOVE_TIMEOUT_MS })
  return { ...removal, message: `${removal.message}; ${pruned}` }
}

const outcome = await watchReview({
  checks,
  pause: () => sleep(pollMs),
  ownsClaim: () => claimHasHandle(claim.path, { token: claim.token, handle }),
  tabState: () => tabStateOf(orcaOr(showTabArgs({ handle }))),
  isIdle: () => isIdleReply(orcaOr(idleArgs({ handle }))),
  pull: readPull,
  closeTab: () => orcaOr(closeTabArgs({ handle })).ok,
  cleanUp
})

if (outcome) appendFileSync(join(stateDir, 'finished.log'), `${new Date().toISOString()} ${url} ${handle}: ${outcome}\n`)
