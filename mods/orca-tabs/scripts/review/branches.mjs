import { fetchHead, treeUsing } from './finish.mjs'
import { remoteRepo, sameRefOn } from './lib.mjs'

const OPEN_FROM_BRANCH = 'query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){associatedPullRequests(states:OPEN){totalCount}}}}'
const COUNT_ONLY = /^\d+$/
const SYMREF_HEAD = /^ref: (.+)\tHEAD$/

const settled = message => ({ settled: true, message })
const retry = message => ({ settled: false, message })
const gone = message => ({ settled: true, gone: true, message })
const disowned = side => retry(`kept the ${side} branch: this review no longer holds the pull request`)

const pathOf = repo => repo.slice(repo.indexOf('/') + 1)

const openListings = {
  github: ({ repo, pr }) => {
    const [, owner, name] = repo.split('/')
    const headFilter = ['-f', `query=${OPEN_FROM_BRANCH}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `ref=refs/heads/${pr.branch}`]
    return [
      ['gh', ['api', '--hostname', 'github.com', 'graphql', ...headFilter, '--jq', '.data.repository.ref.associatedPullRequests.totalCount']],
      ['gh', ['pr', 'list', '--repo', repo, '--base', pr.branch, '--state', 'open', '--json', 'number', '--jq', 'length']]
    ]
  },
  gitlab: async ({ repo, pr, list }) => {
    const path = pathOf(repo)
    const project = await list('glab', ['api', '--hostname', 'gitlab.com', `projects/${encodeURIComponent(path)}`])
    if (!project) return null
    const parent = JSON.parse(project.join('\n')).forked_from_project?.path_with_namespace
    const counting = (target, flag) => ['glab', ['mr', 'list', '-R', `https://gitlab.com/${target}`, flag, pr.branch, '--output', 'json', '--jq', 'length']]
    return [counting(path, '--source-branch'), counting(path, '--target-branch'), ...(parent ? [counting(parent, '--source-branch')] : [])]
  }
}

const openUsersOf = async spec => {
  const listings = await openListings[spec.forge](spec)
  if (!listings) return null
  const answers = await Promise.all(listings.map(([command, args]) => spec.list(command, args)))
  const counts = answers.map(lines => lines?.join('') ?? '')
  if (!counts.every(count => COUNT_ONLY.test(count))) return null
  return counts.reduce((total, count) => total + Number(count), 0)
}

const holderTree = ({ main, ref, git, isSameRef }) => {
  const porcelain = git(['worktree', 'list', '--porcelain'], main)
  return porcelain === null ? undefined : treeUsing({ porcelain, tree: main, ref, git, isSameRef })
}

const recorded = (line, record) => {
  try {
    record(line)
    return line
  } catch (error) {
    return `${line} (not logged: ${error.message})`
  }
}

const localBranchOutcome = spec => {
  const { main, forge, number, pr, ref, defaultRef, git, owns, record } = spec
  const listed = git(['for-each-ref', '--format=%(refname)', 'refs/heads'], main)
  if (listed === null) return retry('kept the local branch: it could not be read')
  const isSameRef = sameRefOn({ tree: main, git })
  const heads = listed.split('\n')
  const stored = heads.includes(ref) ? ref : heads.find(head => isSameRef(head, ref))
  if (!stored) return gone('no local branch')
  if (defaultRef && isSameRef(defaultRef, stored)) return settled('kept the local branch: it is the default branch')
  if (!fetchHead({ tree: main, forge, number, pr, git })) return retry('kept the local branch: the merged commit could not be fetched')
  const ahead = git(['rev-list', '--count', `${pr.head}..${stored}`], main)
  if (ahead === null) return retry('kept the local branch: it could not be compared with the merged commit')
  if (ahead !== '0') return settled('kept the local branch: it has commits the pull request does not')
  if (!owns()) return disowned('local')
  const inUse = 'kept the local branch: a worktree is using it'
  const holder = () => holderTree({ main, ref: stored, git, isSameRef })
  const held = holder()
  if (held === undefined) return retry('kept the local branch: the worktrees could not be listed')
  if (held) return settled(inUse)
  const name = stored.slice('refs/heads/'.length)
  const deleted = git(['branch', '-D', name], main)
  if (deleted === null) return holder() ? settled(inUse) : retry('kept the local branch: git would not delete it')
  if (name !== pr.branch) git(['config', '--remove-section', `branch.${pr.branch}`], main)
  return gone(recorded(deleted.replace(/\.$/, ''), record))
}

const originUrls = ({ main, git }) => [[], ['--push']].map(direction => git(['remote', 'get-url', ...direction, '--all', 'origin'], main))

const remoteBranchOutcome = async ({ tip, ...spec }) => {
  const { main, repo, pr, ref, list, owns } = spec
  const urls = originUrls(spec)
  if (urls.includes(null)) return retry('kept the remote branch: the URLs of origin could not be read')
  if (!urls.join('\n').split('\n').every(url => remoteRepo(url) === repo)) return settled('kept the remote branch: origin is another repository')
  if (!tip) return gone('no remote branch')
  if (tip !== pr.head) return settled('kept the remote branch: it moved after the merge')
  const users = await openUsersOf(spec)
  if (users === null) return retry('kept the remote branch: its open pull requests could not be listed')
  if (users) return settled('kept the remote branch: an open pull request uses it')
  if (!owns()) return disowned('remote')
  const deleted = await list('git', ['push', '--quiet', `--force-with-lease=${ref}:${pr.head}`, 'origin', `:${ref}`])
  return deleted ? gone('deleted the remote branch') : retry('the remote branch could not be deleted')
}

const cachedOnce = (isFinal, outcomeOf) => {
  let done
  return async spec => {
    if (done) return done
    const outcome = await outcomeOf(spec)
    if (isFinal(outcome)) done = outcome
    return outcome
  }
}

export const mergedBranchRemoval = fixed => {
  const local = cachedOnce(outcome => outcome.gone, localBranchOutcome)
  const remote = cachedOnce(outcome => outcome.settled, remoteBranchOutcome)
  return pr => removeMergedBranches({ ...fixed, pr }, { local, remote })
}

const removeMergedBranches = async (spec, sides) => {
  const { pr, list } = spec
  if (!pr.merged) return settled('kept the branches: the pull request was closed without merging')
  if (!pr.branch) return settled('the branch belongs to a fork')
  const ref = `refs/heads/${pr.branch}`
  const found = await list('git', ['ls-remote', '--symref', 'origin', 'HEAD', ref])
  if (!found) return retry('kept the branches: origin could not be read')
  const defaultRef = found.map(line => SYMREF_HEAD.exec(line)?.[1]).find(Boolean)
  if (defaultRef === ref) return settled(`kept ${pr.branch}: it is the default branch`)
  const tip = found.map(line => line.split('\t')).find(([, name]) => name === ref)?.[0]
  const outcomes = [await sides.local({ ...spec, ref, defaultRef }), await sides.remote({ ...spec, ref, tip })]
  return {
    settled: outcomes.every(outcome => outcome.settled),
    message: outcomes.map(outcome => outcome.message).join(', ')
  }
}
