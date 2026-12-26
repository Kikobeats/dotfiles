import { fetchHead } from './finish.mjs'
import { remoteRepo } from './lib.mjs'

const OPEN_FROM_BRANCH = 'query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){associatedPullRequests(states:OPEN){totalCount}}}}'
const COUNT_ONLY = /^\d+$/
const FETCH_WRITING_NOTHING_ELSE = ['fetch', '-q', '--no-tags', '--no-prune', '--no-write-fetch-head', '--no-recurse-submodules', '.']

const settled = message => ({ settled: true, message })
const retry = message => ({ settled: false, message })
const gone = message => ({ settled: true, gone: true, message })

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

const checkedOut = ({ main, ref, git }) => git(['worktree', 'list', '--porcelain'], main)?.split('\n').includes(`branch ${ref}`)

const localBranchOutcome = spec => {
  const { main, forge, number, pr, ref, git } = spec
  const listed = git(['for-each-ref', '--format=%(objectname) %(refname) %(symref)', ref], main)
  if (listed === null) return retry('kept the local branch: it could not be read')
  const [tip, , target] = listed.split('\n').map(line => line.split(' ')).find(([, name]) => name === ref) ?? []
  if (!tip) return gone('no local branch')
  if (target) return settled('kept the local branch: it is a symbolic ref')
  if (!fetchHead({ tree: main, forge, number, pr, git })) return retry('kept the local branch: the merged commit could not be fetched')
  const ahead = git(['rev-list', '--count', `${pr.head}..${tip}`], main)
  if (ahead === null) return retry('kept the local branch: it could not be compared with the merged commit')
  if (ahead !== '0') return settled('kept the local branch: it has commits the pull request does not')
  if (git([...FETCH_WRITING_NOTHING_ELSE, `${ref}:${ref}`], main) === null) {
    const inUse = 'kept the local branch: a worktree is using it'
    return checkedOut(spec) ? settled(inUse) : retry(inUse)
  }
  if (git(['update-ref', '-d', ref, tip], main) === null) return retry('kept the local branch: it could not be deleted')
  if (checkedOut(spec) !== false) {
    if (git(['update-ref', ref, tip, ''], main) === null) return gone(`deleted the local branch while a worktree may hold it, restore it with git branch ${pr.branch} ${tip}`)
    return retry('kept the local branch: no proof that no worktree took it during the delete')
  }
  git(['config', '--remove-section', `branch.${pr.branch}`], main)
  return gone('deleted the local branch')
}

const originUrls = ({ main, git }) => [[], ['--push']].map(direction => git(['remote', 'get-url', ...direction, '--all', 'origin'], main))

const remoteBranchOutcome = async ({ tip, ...spec }) => {
  const { main, repo, pr, ref, list } = spec
  const urls = originUrls(spec)
  if (urls.includes(null)) return retry('kept the remote branch: the URLs of origin could not be read')
  if (!urls.join('\n').split('\n').every(url => remoteRepo(url) === repo)) return settled('kept the remote branch: origin is another repository')
  if (!tip) return gone('no remote branch')
  if (tip !== pr.head) return settled('kept the remote branch: it moved after the merge')
  const users = await openUsersOf(spec)
  if (users === null) return retry('kept the remote branch: its open pull requests could not be listed')
  if (users) return settled('kept the remote branch: an open pull request uses it')
  const deleted = await list('git', ['push', '--quiet', `--force-with-lease=${ref}:${pr.head}`, 'origin', `:${ref}`])
  return deleted ? gone('deleted the remote branch') : retry('the remote branch could not be deleted')
}

const onceGone = outcomeOf => {
  let done
  return async spec => {
    if (done) return done
    const outcome = await outcomeOf(spec)
    if (outcome.gone) done = outcome
    return outcome
  }
}

export const mergedBranchRemoval = fixed => {
  const local = onceGone(localBranchOutcome)
  const remote = onceGone(remoteBranchOutcome)
  return pr => removeMergedBranches({ ...fixed, pr }, { local, remote })
}

const removeMergedBranches = async (spec, sides) => {
  const { pr, list } = spec
  if (!pr.merged) return settled('kept the branches: the pull request was closed without merging')
  if (!pr.branch) return settled('the branch belongs to a fork')
  const ref = `refs/heads/${pr.branch}`
  const found = await list('git', ['ls-remote', '--symref', 'origin', 'HEAD', ref])
  if (!found) return retry('kept the branches: origin could not be read')
  if (found.includes(`ref: ${ref}\tHEAD`)) return settled(`kept ${pr.branch}: it is the default branch`)
  const tip = found.map(line => line.split('\t')).find(([, name]) => name === ref)?.[0]
  const outcomes = [await sides.local({ ...spec, ref }), await sides.remote({ ...spec, ref, tip })]
  return {
    settled: outcomes.every(outcome => outcome.settled),
    message: outcomes.map(outcome => outcome.message).join(', ')
  }
}
