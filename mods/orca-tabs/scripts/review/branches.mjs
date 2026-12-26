import { deleteBranch, fetchHead } from './finish.mjs'
import { remoteRepo } from './lib.mjs'

const settled = message => ({ settled: true, message })
const retry = message => ({ settled: false, message })

const defaultBranchOf = ({ main, git }) => git(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], main)?.replace(/^origin\//, '')

const pathOf = repo => repo.slice(repo.indexOf('/') + 1)

const openListings = {
  github: (repo, branch) => ['--head', '--base'].map(flag => ['gh', ['pr', 'list', '--repo', repo, flag, branch, '--state', 'open', '--json', 'number']]),
  gitlab: (repo, branch) => ['--source-branch', '--target-branch'].map(flag => ['glab', ['mr', 'list', '-R', pathOf(repo), flag, branch, '--output', 'json']])
}

const openUsersOf = async ({ forge, repo, branch, list }) => {
  let users = 0
  for (const [command, args] of openListings[forge](repo, branch)) {
    const listed = await list(command, args)
    if (!listed) return null
    users += JSON.parse(listed.join('\n')).length
  }
  return users
}

const localBranchOutcome = ({ main, forge, number, pr, git }) => {
  const tip = git(['rev-parse', '-q', '--verify', `refs/heads/${pr.branch}`], main)
  if (!tip) return settled('no local branch')
  if (!fetchHead({ tree: main, forge, number, pr, git })) return retry('kept the local branch: the merged commit could not be fetched')
  if (git(['merge-base', '--is-ancestor', tip, pr.head], main) === null) return settled('kept the local branch: it has commits the pull request does not')
  return deleteBranch({ branch: pr.branch, head: tip, main, git })
    ? settled('deleted the local branch')
    : settled('kept the local branch: it is checked out')
}

const remoteBranchOutcome = async ({ main, forge, repo, pr, list, git }) => {
  const origin = git(['remote', 'get-url', 'origin'], main)
  if (!origin || remoteRepo(origin)?.toLowerCase() !== repo.toLowerCase()) return settled('kept the remote branch: origin is another repository')
  const ref = `refs/heads/${pr.branch}`
  const found = await list('git', ['ls-remote', 'origin', ref])
  if (!found) return retry('the remote branch could not be read')
  const tip = found.map(line => line.split('\t')).find(([, name]) => name === ref)?.[0]
  if (!tip) return settled('no remote branch')
  if (tip !== pr.head) return settled('kept the remote branch: it moved after the merge')
  const users = await openUsersOf({ forge, repo, branch: pr.branch, list })
  if (users === null) return retry('kept the remote branch: its open pull requests could not be listed')
  if (users) return settled('kept the remote branch: an open pull request uses it')
  const deleted = await list('git', ['push', '--quiet', `--force-with-lease=${ref}:${pr.head}`, 'origin', `:${ref}`])
  return deleted ? settled('deleted the remote branch') : retry('the remote branch could not be deleted')
}

export const removeMergedBranches = async spec => {
  const { main, pr, git } = spec
  if (!pr.merged) return settled('kept the branches: the pull request was closed without merging')
  if (!pr.branch) return settled('the branch belongs to a fork')
  if (pr.branch === defaultBranchOf({ main, git })) return settled(`kept ${pr.branch}: it is the default branch`)
  const outcomes = [localBranchOutcome(spec), await remoteBranchOutcome(spec)]
  return {
    settled: outcomes.every(outcome => outcome.settled),
    message: outcomes.map(outcome => outcome.message).join(', ')
  }
}
