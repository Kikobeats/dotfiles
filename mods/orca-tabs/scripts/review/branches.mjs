import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { fetchHead } from './finish.mjs'
import { remoteRepo } from './lib.mjs'

const OPEN_FROM_BRANCH = 'query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$ref){associatedPullRequests(states:OPEN){totalCount}}}}'
const COUNT_ONLY = /^\d+$/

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

const namingOf = ({ main, git }) => {
  const ignoresCase = git(['config', '--type=bool', '--default=false', 'core.ignorecase'], main)
  const storage = git(['config', '--default=files', 'extensions.refstorage'], main)
  const commonDir = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], main)
  if (ignoresCase === null || storage === null || commonDir === null) return null
  const folded = ignoresCase === 'true' && !storage.startsWith('reftable') && existsSync(join(commonDir, 'head'))
  return { commonDir, folded }
}

const matchesOf = (names, wanted, folded) => {
  if (names.includes(wanted)) return [wanted]
  return folded ? names.filter(name => name.toLowerCase() === wanted.toLowerCase()) : []
}

const HOLDING_FILES = ['rebase-merge/head-name', 'rebase-merge/update-refs', 'rebase-apply/head-name', 'BISECT_START']

const linesIfPresent = path => {
  try {
    return readFileSync(path, 'utf8').split('\n')
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  }
}

const readHeldByOperations = commonDir => {
  const linked = join(commonDir, 'worktrees')
  const gitDirs = [commonDir, ...(existsSync(linked) ? readdirSync(linked).map(name => join(linked, name)) : [])]
  const held = gitDirs.flatMap(dir => HOLDING_FILES.flatMap(file => linesIfPresent(join(dir, file))))
  return held.map(name => (name.startsWith('refs/') ? name : `refs/heads/${name}`))
}

const refsHeldByOperations = commonDir => {
  try {
    return readHeldByOperations(commonDir)
  } catch {
    return null
  }
}

const checkedOut = ({ main, ref, git }, folded) => {
  const listed = git(['worktree', 'list', '--porcelain'], main)
  return listed === null ? undefined : matchesOf(listed.split('\n'), `branch ${ref}`, folded).length > 0
}

const IN_USE = 'kept the local branch: a worktree is using it'

const recorded = (line, record) => {
  try {
    record(line)
    return line
  } catch (error) {
    return `${line} (not logged: ${error.message})`
  }
}

const holdOn = (spec, { commonDir, folded }) => {
  const inUse = checkedOut(spec, folded)
  const operations = refsHeldByOperations(commonDir)
  if (inUse === undefined || !operations) return retry('kept the local branch: the worktrees could not be listed')
  if (inUse) return settled(IN_USE)
  return matchesOf(operations, spec.ref, folded).length ? retry('kept the local branch: a rebase or bisect is using it') : null
}

const settingsDropped = ({ main, pr, git }) => {
  const section = `branch.${pr.branch}`
  git(['config', '--remove-section', section], main)
  const keys = git(['config', '--local', '--list', '--name-only'], main)
  return keys !== null && keys.split('\n').every(key => key.slice(0, key.lastIndexOf('.')) !== section)
}

const SETTINGS_STAYED = 'but its settings could not be removed'

const localBranchOutcome = spec => {
  const { main, forge, number, pr, ref, defaults, git, owns, record } = spec
  const naming = namingOf(spec)
  if (!naming) return retry('kept the local branch: the repository could not be read')
  const { folded } = naming
  const listed = git(['for-each-ref', '--format=%(refname)', folded ? 'refs/heads' : ref], main)
  if (listed === null) return retry('kept the local branch: it could not be read')
  const [stored, ...others] = matchesOf(listed.split('\n'), ref, folded)
  if (!stored) return folded && owns() && !settingsDropped(spec) ? retry(`no local branch, ${SETTINGS_STAYED}`) : gone('no local branch')
  if (matchesOf(defaults, ref, folded).length) return settled('kept the local branch: it is the default branch')
  if (others.length) return settled('kept the local branch: several branches match its name')
  if (!fetchHead({ tree: main, forge, number, pr, git })) return retry('kept the local branch: the merged commit could not be fetched')
  const ahead = git(['rev-list', '--count', `${pr.head}..${stored}`], main)
  const tip = git(['rev-parse', '-q', '--verify', stored], main)
  if (ahead === null || tip === null) return retry('kept the local branch: it could not be compared with the merged commit')
  if (ahead !== '0') return settled('kept the local branch: it has commits the pull request does not')
  const held = holdOn(spec, naming)
  if (held) return held
  if (!owns()) return disowned('local')
  const deleted = git(['branch', '-D', stored.slice('refs/heads/'.length)], main)
  if (deleted === null) return checkedOut(spec, folded) ? settled(IN_USE) : retry('kept the local branch: git would not delete it')
  const line = deleted.replace(/\.$/, '')
  const taken = holdOn(spec, naming)
  if (taken) {
    return git(['update-ref', stored, tip, ''], main) === null ? gone(recorded(`${line}, which a worktree had just taken`, record)) : taken
  }
  const report = recorded(line, record)
  return stored !== ref && !settingsDropped(spec) ? retry(`${report}, ${SETTINGS_STAYED}`) : gone(report)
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
  const defaults = found.filter(line => line.startsWith('ref: ')).map(line => line.slice('ref: '.length).split('\t')[0])
  if (defaults.includes(ref)) return settled(`kept ${pr.branch}: it is the default branch`)
  const tip = found.map(line => line.split('\t')).find(([, name]) => name === ref)?.[0]
  const outcomes = [await sides.local({ ...spec, ref, defaults }), await sides.remote({ ...spec, ref, tip })]
  return {
    settled: outcomes.every(outcome => outcome.settled),
    message: outcomes.map(outcome => outcome.message).join(', ')
  }
}
