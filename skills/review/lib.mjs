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

export const AGENTS = ['claude', 'grok']

const FOLDER_TRUST = {
  grok: tree => ['--trust', '--cwd', tree, 'models']
}

export const folderTrustArgs = ({ agent, tree }) => FOLDER_TRUST[agent]?.(tree) ?? null

export const reviewPrompt = url => `/microlink-loop-review ${url}`

export const launchArgs = ({ agent, url, tree }) => [
  'agent', 'launch',
  '--agent', agent,
  '--worktree', `path:${tree}`,
  '--prompt', reviewPrompt(url),
  '--surface', 'terminal',
  '--focus',
  '--json'
]
