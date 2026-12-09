const PULL_REQUEST_NUMBER = /^\d+$/
const PULL_REQUEST_URL = /^https:\/\/([^/]+)\/(.+?)\/(?:-\/merge_requests|pull)\/(\d+)(?:[/?#].*)?$/
const GITHUB_STYLE_REPO_PATH = /^[^/]+\/[^/]+$/
const URL_TOKEN = /https:\/\/[^\s"'`<>()[\]{}]*/g
const PULL_REQUEST_PATH = /\/(?:-\/merge_requests|pull)\/\d+/
const FORGE_ANSWERED_NO_PULL_REQUEST =
  /no (?:open )?(?:pull|merge) requests? (?:found|available)|could not resolve to a pullrequest|404 not found/i
const SCP_REMOTE = /^(?:[^@/]+@)?([^/:]+):\/?(?!\/)(.+?)(?:\.git)?\/?$/
const URL_REMOTE = /^[\w+]+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/
const PUBLIC_FORGE_HOSTS = ['github.com', 'gitlab.com']

export type Forge = 'github' | 'gitlab'

export type RemoteRepo = { host: string; path: string }

export type Outcome = { ok: true; url: string } | { ok: false; message: string; isDefinitive?: boolean }

export type Target = { ok: true; target: string | null } | { ok: false; message: string }

export const isPullRequestUrl = (value: string): boolean => PULL_REQUEST_URL.test(value)

const withoutLeadingZeros = (number: string): string => number.replace(/^0+(?=\d)/, '')

export const parseRemote = (remote: string): RemoteRepo | null => {
  const trimmed = remote.trim()
  const match = trimmed.match(URL_REMOTE) ?? trimmed.match(SCP_REMOTE)
  return match?.[1] && match[2] ? { host: match[1].toLowerCase(), path: match[2].toLowerCase() } : null
}

export const forgeOf = (remote: RemoteRepo | null): Forge | null => {
  if (remote?.host === 'gitlab.com') return 'gitlab'
  if (remote?.host === 'github.com') return 'github'
  return null
}

export const oneLine = (message: string): string => message.replace(/\s+/g, ' ').trim()

export const parseTarget = (args: string): Target => {
  const given = args.split(/\s+/).filter(Boolean)
  if (given.length > 1) return { ok: false, message: 'pass one pull request, a url or a number' }
  const [target = null] = given
  if (target && !isPullRequestUrl(target) && !PULL_REQUEST_NUMBER.test(target)) {
    return { ok: false, message: `${target} is not a pull request url or number` }
  }
  return { ok: true, target }
}

export const viewCommand = (forge: Forge, target: string | null): string[] => {
  const which = target ? [target] : []
  return forge === 'github'
    ? ['gh', 'pr', 'view', ...which, '--json', 'url']
    : ['glab', 'mr', 'view', ...which, '--output', 'json']
}

export const urlOfView = (forge: Forge, stdout: string): string | undefined => {
  try {
    const view = JSON.parse(stdout)
    return forge === 'github' ? view?.url : view?.web_url
  } catch {
    return undefined
  }
}

export const forgeAnsweredNoPullRequest = (output: string): boolean => FORGE_ANSWERED_NO_PULL_REQUEST.test(output)

export type PullRequestLink = { url: string; host: string; path: string; number: string }

const linkOf = (url: string): PullRequestLink | null => {
  const match = url.match(PULL_REQUEST_URL)
  if (!match?.[1] || !match[2] || !match[3]) return null
  const path = match[2].toLowerCase()
  if (url.includes('/pull/') && !GITHUB_STYLE_REPO_PATH.test(path)) return null
  return { url, host: match[1].toLowerCase(), path, number: withoutLeadingZeros(match[3]) }
}

export const pullRequestLinksIn = (text: string): PullRequestLink[] =>
  [...text.matchAll(URL_TOKEN)].flatMap(([token]) => {
    const path = token.match(PULL_REQUEST_PATH)
    if (path?.index === undefined) return []
    const link = linkOf(token.slice(0, path.index + path[0].length))
    return link ? [link] : []
  })

const identityOf = ({ host, path, number }: PullRequestLink): string => `${host}/${path}#${number}`

export const onlyPullRequestIn = (text: string): PullRequestLink | null => {
  const links = pullRequestLinksIn(text)
  return new Set(links.map(identityOf)).size === 1 ? (links[0] ?? null) : null
}

const isHostAlias = (host: string): boolean => !host.includes('.')

export const belongsTo = (link: Pick<PullRequestLink, 'host' | 'path'>, remote: RemoteRepo): boolean =>
  link.path === remote.path &&
  (link.host === remote.host || (isHostAlias(remote.host) && PUBLIC_FORGE_HOSTS.includes(link.host)))
