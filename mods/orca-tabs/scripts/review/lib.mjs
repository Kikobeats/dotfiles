import { realpathSync } from 'node:fs'

import { quoteFor } from '../fork-tab/lib.mjs'

const PULL_REQUEST_NUMBER = /^\d+$/
const PULL_REQUEST_URL = /^https:\/\/([^/]+)\/(.+?)\/(?:-\/merge_requests|pull)\/(\d+)(?:[/?#].*)?$/

export const pullRequestRepo = url => {
  const match = url.match(PULL_REQUEST_URL)
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null
}

export const remoteRepo = remote => {
  const match = remote.trim().match(/^(?:[\w+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/](.+?)(?:\.git)?\/?$/)
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null
}

export const forgeOf = repo => {
  if (repo?.startsWith('gitlab.com/')) return 'gitlab'
  if (repo?.startsWith('github.com/')) return 'github'
  return null
}

export const isPullRequestUrl = value => PULL_REQUEST_URL.test(value)

export const pullRequestNumber = url => url.match(PULL_REQUEST_URL)?.[3] ?? null

const trustedPaths = tree => {
  try {
    const real = realpathSync(tree)
    return real === tree ? [tree] : [tree, real]
  } catch {
    return [tree]
  }
}

const CLAUDE_REVIEW_FLAGS = ['--model', 'sonnet', '--effort', 'medium']

const LAUNCHERS = {
  claude: {
    orcaAgent: 'claude',
    flags: CLAUDE_REVIEW_FLAGS,
    command: ({ prompt, quote }) => `claude --dangerously-skip-permissions ${CLAUDE_REVIEW_FLAGS.join(' ')} -- ${quote(prompt)}`
  },
  gemini: {
    orcaAgent: 'antigravity',
    command: ({ tree, prompt, quote }) =>
      `agy --dangerously-skip-permissions --settings ${quote(JSON.stringify({ trustedWorkspaces: trustedPaths(tree) }))} --prompt-interactive ${quote(prompt)}`
  },
  grok: {
    orcaAgent: 'grok',
    command: ({ prompt, quote }) => `grok --permission-mode bypassPermissions -- ${quote(prompt)}`
  }
}

export const AGENTS = Object.keys(LAUNCHERS)

const FOLDER_TRUST = {
  grok: tree => ['--trust', '--cwd', tree, 'models']
}

export const folderTrustArgs = ({ agent, tree }) => FOLDER_TRUST[agent]?.(tree) ?? null

export const reviewPrompt = url => `/microlink-loop-review ${url}`

export const reviewTitle = url => `rev: ${pullRequestRepo(url)?.split('/').pop()}#${pullRequestNumber(url)}`

export const renameTabArgs = ({ handle, title }) => ['terminal', 'rename', '--terminal', handle, '--title', title, '--json']

export const closeTabArgs = ({ handle }) => ['terminal', 'close', '--terminal', handle, '--json']

export const showTabArgs = ({ handle }) => ['terminal', 'show', '--terminal', handle, '--json']

const IDLE_TIMEOUT_MS = '3000'

export const idleArgs = ({ handle }) => ['terminal', 'wait', '--terminal', handle, '--for', 'tui-idle', '--timeout-ms', IDLE_TIMEOUT_MS, '--json']

export const listTabsArgs = () => ['terminal', 'list', '--limit', '10000', '--json']

export const removeTreeArgs = ({ tree }) => ['worktree', 'rm', '--worktree', `path:${tree}`, '--json']

export const orcaReason = reply => reply.error?.message ?? 'unknown error'

export const nameWorkspaceArgs = ({ tree, title }) => ['worktree', 'set', '--worktree', `path:${tree}`, '--display-name', title, '--json']

const launchInTreeArgs = ({ agent, url, tree }) => [
  'agent', 'launch',
  '--agent', LAUNCHERS[agent].orcaAgent,
  '--worktree', `path:${tree}`,
  '--prompt', reviewPrompt(url),
  ...(LAUNCHERS[agent].flags ?? []),
  '--surface', 'terminal',
  '--json'
]

const launchNextToCallerArgs = ({ agent, url, tree, caller, shell }) => {
  const quote = quoteFor(shell)
  return [
    'terminal', 'create',
    '--worktree', `id:${caller}`,
    '--title', reviewTitle(url),
    '--command', `cd ${quote(tree)} && ${LAUNCHERS[agent].command({ tree, prompt: reviewPrompt(url), quote })}`,
    '--json'
  ]
}

export const launchArgs = spec => (spec.caller ? launchNextToCallerArgs(spec) : launchInTreeArgs(spec))

export const launchedHandle = reply => reply.result?.outcome?.handle ?? reply.result?.terminal?.handle

const LINK_FLAG = { github: '--pr', gitlab: '--gitlab-mr' }

export const createTreeArgs = ({ repoRoot, branch, remote = 'origin', forge, number, caller = null }) => [
  'worktree', 'create',
  '--repo', `path:${repoRoot}`,
  '--name', `review-${number}`,
  ...(caller ? ['--parent-worktree', `id:${caller}`] : ['--no-parent']),
  '--base-branch', `${remote}/${branch}`,
  '--branch', branch,
  LINK_FLAG[forge], number,
  '--setup', 'skip',
  '--json'
]

export const oneLine = message => message.replace(/\s+/g, ' ').trim()

export const oneTarget = words => {
  const given = words.map(word => word.trim()).filter(Boolean)
  if (given.length > 1) return { ok: false, message: 'pass one pull request, a url or a number' }
  const [target = null] = given
  if (target && !isPullRequestUrl(target) && !PULL_REQUEST_NUMBER.test(target)) {
    return { ok: false, message: `${target} is not a pull request url or number` }
  }
  return { ok: true, target }
}
