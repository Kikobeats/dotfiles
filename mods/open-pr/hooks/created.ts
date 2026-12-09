import { type RemoteRepo, belongsTo, isPullRequestUrl } from './pull-request'
import { type GitInvocation, gitInvocationsIn, isPlainWord, readShell } from './shell'

const NAMES_FORGE_CLI = /\b(?:gh|glab)\b/
const NAMES_CREATE = /\b(?:create|new)\b/
const LONGEST_COMMAND = 64 * 1024
const CREATE_CALL =
  /(?:^|[;&|(\n])[ \t]*(?:(?:command|env)[ \t]+)?(?:\w+=\S*[ \t]+)*(gh[ \t]+pr|glab[ \t]+mr)[ \t]+(?:create|new)\b([^;&|\n)]*)/gm
const ELSEWHERE =
  /(?:^|[\s;&|(])(?:cd|pushd|popd)(?=[\s;&|)]|$)|\s(?:-R|(?:--repo|--git-dir|--work-tree)(?:\s|=))|\b(?:GH_REPO|GITLAB_REPO|GIT_DIR|GIT_WORK_TREE)=/
const FORGE_CHECKOUT = /\b(?:gh[ \t]+pr|glab[ \t]+mr)[ \t]+checkout\b/
const GIT_OPTIONS_FOR_ANOTHER_REPO = new Set(['-C', '--git-dir', '--work-tree'])
const GIT_SUBCOMMANDS_SWITCHING_BRANCH = new Set(['checkout', 'switch', 'worktree'])
const GH_HEAD_FLAG = /(?:^|\s)(?:--head|-[A-Za-z]*H)(?:\s+|=)(\S+)/g
const GLAB_HEAD_FLAG = /(?:^|\s)(?:--source-branch|-[A-Za-z]*s)(?:\s+|=)(\S+)/g
const SUBSTITUTION = /[$<>]\(|`/
const GH_ATTACHED_HEAD = /(?:^|\s)-[A-Za-z]*H[^\s=]/
const GLAB_ATTACHED_HEAD = /(?:^|\s)-[A-Za-z]*s[^\s=]/
const MAX_RECORDS = 100
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/

export type Creation = { host: string; path: string; branch: string; commit: string; recordedAt: number; url: string }

export type CreateCall = { head: string | null }

const runsInAnotherRepo = ({ options }: GitInvocation): boolean =>
  options.some(option => GIT_OPTIONS_FOR_ANOTHER_REPO.has(option.split('=')[0] ?? ''))

const switchesBranch = ({ subcommand }: GitInvocation): boolean => GIT_SUBCOMMANDS_SWITCHING_BRANCH.has(subcommand ?? '')

const branchOfHead = (head: string): string => head.slice(head.lastIndexOf(':') + 1)

export const mightCreate = (command: string): boolean =>
  command.length <= LONGEST_COMMAND && NAMES_FORGE_CLI.test(command) && NAMES_CREATE.test(command)

type CreateCalls = { shell: string; calls: RegExpExecArray[] } | 'unattributable'

const createCallsOf = (shell: string): RegExpExecArray[] => [...shell.matchAll(CREATE_CALL)]

const createCallsIn = (command: string): CreateCalls => {
  if (!mightCreate(command)) return { shell: '', calls: [] }
  const read = readShell(command)
  if (read === null || read.quotedSubstitutions.some(inner => createCallsOf(inner).length > 0)) return 'unattributable'
  return { shell: read.shell, calls: createCallsOf(read.shell) }
}

export const hasCreateCall = (command: string): boolean => {
  const found = createCallsIn(command)
  return found === 'unattributable' || found.calls.length > 0
}

export const createCallOf = (command: string): CreateCall | null => {
  const found = createCallsIn(command)
  if (found === 'unattributable') return null
  const { shell, calls } = found
  const [call] = calls
  if (!call || calls.length > 1 || ELSEWHERE.test(shell) || SUBSTITUTION.test(call[2] ?? '')) return null
  const gitInvocations = gitInvocationsIn(shell)
  if (gitInvocations.some(runsInAnotherRepo)) return null
  const isGh = call[1]?.startsWith('gh')
  if ((isGh ? GH_ATTACHED_HEAD : GLAB_ATTACHED_HEAD).test(call[2] ?? '')) return null
  const headFlag = isGh ? GH_HEAD_FLAG : GLAB_HEAD_FLAG
  const head = [...(call[2] ?? '').matchAll(headFlag)].at(-1)?.[1]
  if (head === undefined) {
    return gitInvocations.some(switchesBranch) || FORGE_CHECKOUT.test(shell) ? null : { head: null }
  }
  const branch = branchOfHead(head)
  return isPlainWord(branch) ? { head: branch } : null
}

const sameBranchOfRepo = (a: Creation, b: Creation): boolean =>
  a.host === b.host && a.path === b.path && a.branch === b.branch

export const withCreation = (records: readonly Creation[], creation: Creation): Creation[] =>
  [...records.filter(record => !sameBranchOfRepo(record, creation)), creation].slice(-MAX_RECORDS)

export const withoutBranches = (
  records: readonly Creation[],
  repo: RemoteRepo,
  branches: readonly string[]
): Creation[] =>
  records.filter(record => !(record.host === repo.host && record.path === repo.path && branches.includes(record.branch)))

export const withoutRepo = (records: readonly Creation[], repo: RemoteRepo): Creation[] =>
  records.filter(record => !(record.host === repo.host && record.path === repo.path))

export const createdFor = (records: readonly Creation[], branch: string, remotes: readonly RemoteRepo[]): Creation | null =>
  [...records].reverse().find(record => record.branch === branch && remotes.some(remote => belongsTo(record, remote))) ??
  null

export const asCreations = (stored: unknown): Creation[] =>
  Array.isArray(stored)
    ? stored.filter(
        (record): record is Creation =>
          typeof record?.host === 'string' &&
          typeof record?.path === 'string' &&
          typeof record?.branch === 'string' &&
          typeof record?.commit === 'string' &&
          COMMIT.test(record.commit) &&
          Number.isInteger(record?.recordedAt) &&
          record.recordedAt > 0 &&
          typeof record?.url === 'string' &&
          isPullRequestUrl(record.url)
      )
    : []
