import { execFileSync } from 'node:child_process'

import { AGENTS, folderTrustArgs, forgeOf, isPullRequestUrl, launchArgs, pullRequestRepo, remoteRepo, reviewPrompt } from './lib.mjs'

const COMMAND_OPTIONS = {
  encoding: 'utf8',
  timeout: 60_000,
  maxBuffer: 64 * 1024 * 1024,
  stdio: ['ignore', 'pipe', 'pipe']
}
const MAX_WORKTREES = '10000'

const run = (cmd, args, cwd) => execFileSync(cmd, args, { ...COMMAND_OPTIONS, cwd }).trim()

const fail = message => {
  console.log(`review: ${message.replace(/\s+/g, ' ').trim()}`)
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

const orcaReason = reply => reply.error?.message ?? 'unknown error'

const readPullRequest = (runCommand, cmd, args, tree) => {
  const reply = parseJson(runCommand(cmd, args, tree))
  if (!reply?.state || !(reply.url ?? reply.web_url)) throw new Error(`unexpected reply from ${cmd}`)
  return reply
}

export const pullRequest = ({ forge, target, tree, runCommand = run }) => {
  if (forge === 'github') {
    const fields = 'url,state,headRefName,isCrossRepository'
    const pr = readPullRequest(runCommand, 'gh', ['pr', 'view', ...(target ? [target] : []), '--json', fields], tree)
    return { url: pr.url, open: pr.state === 'OPEN', branch: pr.isCrossRepository ? null : pr.headRefName }
  }
  const mr = readPullRequest(runCommand, 'glab', ['mr', 'view', ...(target ? [target] : []), '--output', 'json'], tree)
  const isFork = mr.source_project_id !== mr.target_project_id
  return { url: mr.web_url, open: mr.state === 'opened', branch: isFork ? null : mr.source_branch }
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

export const targetOf = argv => {
  const args = argv.slice(2).map(item => item.trim()).filter(Boolean)
  if (args.length > 1) return { ok: false, message: 'pass one pull request, a url or a number' }
  return { ok: true, target: args[0] ?? null }
}

export const startReview = ({ agent, target = null, tree, origin, remotes = [], pull, worktree, trees, launch }) => {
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
  const reviewTree = elsewhere ? treeForBranch(elsewhere, branch).path : tree
  const known = worktree(reviewTree)
  if (known.error?.code === 'selector_not_found') return { ok: false, message: `${reviewTree} is not open in Orca` }
  if (!known.ok) return { ok: false, message: `cannot reach Orca: ${orcaReason(known)}` }
  const reply = launch({ agent, url, tree: reviewTree })
  if (!reply.ok) return { ok: false, message: `orca agent launch failed: ${orcaReason(reply)}` }
  return { ok: true, message: `Started ${reviewPrompt(url)} in a ${agent} tab in Orca, in ${reviewTree}.` }
}

const orca = (failure, args) => attempt(() => readOrca(run, args), failure)

const trustFolder = spec => {
  const args = folderTrustArgs(spec)
  if (args) attempt(() => run(spec.agent, args), `${spec.agent} cannot trust ${spec.tree}`)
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
  const remotes = names
    .filter(name => name !== 'origin')
    .map(name => attempt(() => run('git', ['remote', 'get-url', name], tree), `cannot read remote ${name}`))
  const result = startReview({
    agent,
    target,
    tree,
    origin,
    remotes,
    pull: spec => attempt(() => pullRequest(spec), 'cannot read the pull request'),
    worktree: dir => orca('cannot reach Orca', ['worktree', 'show', '--worktree', `path:${dir}`, '--json']),
    trees: repo =>
      attempt(() => openTrees({ repo, list: () => readOrca(run, ['worktree', 'list', '--limit', MAX_WORKTREES, '--json']) }), 'cannot list Orca worktrees'),
    launch: spec => {
      trustFolder(spec)
      return orca('orca agent launch failed', launchArgs(spec))
    }
  })
  if (!result.ok) fail(result.message)
  console.log(result.message)
}
