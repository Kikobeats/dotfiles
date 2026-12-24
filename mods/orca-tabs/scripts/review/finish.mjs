import { basename } from 'node:path'

import { orcaReason } from './lib.mjs'

const IDLE_CHECKS_TO_CLOSE = 2

export const watchReview = async ({ checks, pause, ownsClaim, tabState, isIdle, pull, closeTab, cleanUp }) => {
  let idleChecks = 0
  for (let check = 0; check < checks; check++) {
    await pause()
    const owned = ownsClaim()
    if (owned === false) return null
    const tab = owned ? tabState() : 'unknown'
    if (tab === 'unknown') continue
    if (tab === 'open') {
      idleChecks = isIdle() ? idleChecks + 1 : 0
      if (idleChecks < IDLE_CHECKS_TO_CLOSE) continue
    }
    const pr = pull()
    if (!pr || pr.open) continue
    if (tab === 'open' && !closeTab()) continue
    return `${tab === 'open' ? 'closed the tab' : 'the tab was already closed'}; ${cleanUp(pr)}`
  }
  return null
}

export const tabStateOf = reply => {
  if (reply.ok) return reply.result?.terminal?.connected && !reply.result.terminal.orphaned ? 'open' : 'gone'
  return reply.error?.code === 'terminal_handle_stale' ? 'gone' : 'unknown'
}

const isReviewTree = (tree, number) => new RegExp(`^review-${number}(?:-\\d+)?$`).test(basename(tree))

const otherAgentIn = ({ tree, handle, listTabs }) => {
  const reply = listTabs()
  if (!reply.ok) return `Orca did not list its tabs: ${orcaReason(reply)}`
  if (reply.result.truncated) return 'Orca listed only part of its tabs'
  const other = reply.result.terminals.find(tab => tab.worktreePath === tree && tab.agentIdentity && tab.handle !== handle)
  return other ? `${other.handle} runs an agent in it` : null
}

const HIDDEN_EDIT_FLAG = /^[a-zS]/m

const reasonToKeep = ({ tree, handle, pr, git, listTabs }) => {
  const changes = git(['status', '--porcelain', '--untracked-files=all'], tree)
  if (changes === null) return 'its changes could not be read'
  const flags = git(['ls-files', '-v'], tree)
  if (flags === null) return 'its files could not be listed'
  if (changes || HIDDEN_EDIT_FLAG.test(flags)) return 'it has uncommitted changes'
  if (!pr.branch || git(['branch', '--show-current'], tree) !== pr.branch) return 'it is not on the branch of the pull request'
  if (!pr.head || git(['merge-base', '--is-ancestor', 'HEAD', pr.head], tree) === null) return 'it has commits the pull request does not'
  return otherAgentIn({ tree, handle, listTabs })
}

export const removeReviewTree = ({ tree, main, number, handle, pr, git, listTabs, removeTree }) => {
  if (!isReviewTree(tree, number)) return `kept ${tree}, which the review did not create`
  if (!pr.merged) return `kept ${tree}: the pull request was closed without merging`
  const reason = reasonToKeep({ tree, handle, pr, git, listTabs })
  if (reason) return `kept ${tree}: ${reason}`
  const head = git(['rev-parse', 'HEAD'], tree)
  const removed = removeTree()
  if (!removed.ok) return `kept ${tree}: ${orcaReason(removed)}`
  const ref = `refs/heads/${pr.branch}`
  const left = git(['rev-parse', '-q', '--verify', ref], main)
  if (left === null) return `removed ${tree} and its branch`
  if (left !== head || git(['branch', '-D', pr.branch], main) === null) return `removed ${tree}, kept its branch ${pr.branch}`
  return `removed ${tree} and its branch`
}
