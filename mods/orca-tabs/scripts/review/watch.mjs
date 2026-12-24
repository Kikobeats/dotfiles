import { spawn } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { isIdleReply, removeReviewTree, tabStateOf, watchReview } from './finish.mjs'
import { closeTabArgs, forgeOf, idleArgs, listAgentsArgs, pullRequestNumber, pullRequestRepo, removeTreeArgs, showTabArgs } from './lib.mjs'
import { claimHasHandle } from './registry.mjs'
import { gitOr, orcaOr, pullRequest, run } from './review.mjs'

const POLL_MS = Number(process.env.ORCA_TABS_WATCH_POLL_MS) || 60_000
const WATCH_MS = Number(process.env.ORCA_TABS_WATCH_MS) || 7 * 24 * 60 * 60 * 1000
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

const openFolders = () => {
  try {
    return run('lsof', ['-a', '-d', 'cwd', '-Fcn'])
  } catch (error) {
    return error.stdout || null
  }
}

const lastLineOf = (command, args) =>
  new Promise(resolve => {
    const child = spawn(command, args, { cwd: main, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const timer = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), REMOVE_TIMEOUT_MS)
    let output = ''
    child.stdout.on('data', chunk => (output += chunk))
    child.on('error', error => {
      clearTimeout(timer)
      resolve(`${command} did not run: ${error.message}`)
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(output.trim().split('\n').at(-1) || `${command} said nothing`)
    })
  })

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
  const pruned = await lastLineOf('loop-review-prune', ['--pr', url])
  return { ...removal, message: `${removal.message}; ${pruned}` }
}

const outcome = await watchReview({
  checks: Math.ceil(WATCH_MS / POLL_MS),
  pause: () => sleep(POLL_MS),
  ownsClaim: () => claimHasHandle(claim.path, { token: claim.token, handle }),
  tabState: () => tabStateOf(orcaOr(showTabArgs({ handle }))),
  isIdle: () => isIdleReply(orcaOr(idleArgs({ handle }))),
  pull: readPull,
  closeTab: () => orcaOr(closeTabArgs({ handle })).ok,
  cleanUp
})

if (outcome) appendFileSync(join(stateDir, 'finished.log'), `${new Date().toISOString()} ${url} ${handle}: ${outcome}\n`)
