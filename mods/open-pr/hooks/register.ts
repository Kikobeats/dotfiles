import type { EngineInterface, Register } from 'claude-code'

import {
  type CreateCall,
  type Creation,
  asCreations,
  createCallOf,
  createdFor,
  hasCreateCall,
  withCreation,
  withoutBranches,
  withoutRepo
} from './created'
import { openUrlArgv } from './opener'
import {
  type Outcome,
  type RemoteRepo,
  forgeAnsweredNoPullRequest,
  forgeOf,
  isPullRequestUrl,
  oneLine,
  onlyPullRequestIn,
  parseRemote,
  parseTarget,
  urlOfView,
  viewCommand
} from './pull-request'

const COMMAND = 'open-pr'
const CREATIONS_KEY = 'created'
const BROWSER_TIMEOUT_MS = 30_000

type Run = { exitCode: number; stdout: string; stderr: string }

type Checkout = { ok: true; origin: RemoteRepo | null; remotes: RemoteRepo[] } | Extract<Outcome, { ok: false }>

type Answer = { ok: boolean; text: string }

type Resolved = { ok: true; url: string; fallbackReason?: string } | { ok: false; message: string }

const ENGINE_CALL_PREFIX = /^.*?\$\.process\.run: /

const errorText = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(ENGINE_CALL_PREFIX, '')

const NOT_A_REASON = /^(?:ERROR|warning:.*)$/i

const firstReason = (text: string): string | undefined =>
  text.split('\n').map(line => line.trim()).find(line => line && !NOT_A_REASON.test(line))

const reasonOf = ({ exitCode, stdout, stderr }: Run): string =>
  firstReason(stderr) ?? firstReason(stdout) ?? `exit code ${exitCode}`

const runArgv = async ($: EngineInterface, argv: string[], timeoutMs?: number): Promise<Run> => {
  try {
    return await $.process.run(argv, timeoutMs ? { timeoutMs } : undefined)
  } catch (error) {
    return { exitCode: 127, stdout: '', stderr: errorText(error) }
  }
}

const parseRemotes = (listing: string) => {
  const rows = listing.split('\n').map(line => line.trim().split(/\s+/)).filter(([name, url]) => name && url)
  const originUrl = rows.find(([name]) => name === 'origin')?.[1]
  const remotes = rows.map(([, url]) => parseRemote(url ?? '')).filter((remote): remote is RemoteRepo => remote !== null)
  return { originUrl, remotes }
}

const readCheckout = async ($: EngineInterface): Promise<Checkout> => {
  const listing = await runArgv($, ['git', 'remote', '-v'])
  if (listing.exitCode !== 0) {
    return { ok: false, message: `not in a git checkout with an origin remote: ${reasonOf(listing)}` }
  }
  const { originUrl, remotes } = parseRemotes(listing.stdout)
  if (originUrl === undefined) {
    return { ok: false, message: 'not in a git checkout with an origin remote: no remote named origin' }
  }
  return { ok: true, origin: parseRemote(originUrl), remotes }
}

const currentBranch = async ($: EngineInterface): Promise<string> => {
  const branch = await runArgv($, ['git', 'branch', '--show-current'])
  return branch.exitCode === 0 ? branch.stdout.trim() : ''
}

const askForge = async ($: EngineInterface, target: string | null, origin: RemoteRepo | null): Promise<Outcome> => {
  const forge = forgeOf(origin)
  if (!forge) return { ok: false, message: 'origin is not on github.com or gitlab.com' }
  const view = await runArgv($, viewCommand(forge, target))
  if (view.exitCode !== 0) {
    return {
      ok: false,
      message: `cannot read the pull request: ${reasonOf(view)}`,
      isDefinitive: forgeAnsweredNoPullRequest(`${view.stderr}\n${view.stdout}`)
    }
  }
  const url = urlOfView(forge, view.stdout)
  return url && isPullRequestUrl(url) ? { ok: true, url } : { ok: false, message: `${forge} gave no pull request url` }
}

const STORE_WRITE_ATTEMPTS = 3

const readCreations = async ($: EngineInterface) => {
  try {
    return asCreations(await $.store.get(CREATIONS_KEY))
  } catch {
    return []
  }
}

const commitOf = async ($: EngineInterface, ref: string): Promise<string> => {
  const commit = await runArgv($, ['git', 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  return commit.exitCode === 0 ? commit.stdout.trim() : ''
}

const BRANCH_RESET = /^(?:branch: Created from|branch: Reset to|reset: moving to)/
const REFLOG_FIELDS = ' '

type ReflogEntry = { commit: string; subject: string }

const reflogOf = async ($: EngineInterface, branch: string): Promise<ReflogEntry[] | null> => {
  const reflog = await runArgv($, ['git', 'reflog', 'show', '--format=%H %gs', `refs/heads/${branch}`, '--'])
  if (reflog.exitCode !== 0) return null
  return reflog.stdout
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const split = line.indexOf(REFLOG_FIELDS)
      return { commit: line.slice(0, split), subject: line.slice(split + 1) }
    })
}

const isStillBranchTip = async ($: EngineInterface, branch: string, record: Creation): Promise<boolean> => {
  const entries = await reflogOf($, branch)
  if (!entries) return false
  const recorded = entries.length - record.reflogLength
  return (
    recorded >= 0 &&
    entries[recorded]?.commit === record.commit &&
    !entries.slice(0, recorded + 1).some(entry => BRANCH_RESET.test(entry.subject))
  )
}

const DEFAULT_BRANCH_REF = /^refs\/remotes\/[^/]+\/(?:HEAD|main|master)$/

const defaultBranchRefs = async ($: EngineInterface): Promise<string[] | null> => {
  const refs = await runArgv($, ['git', 'for-each-ref', '--format=%(refname)', 'refs/remotes'])
  return refs.exitCode === 0 ? refs.stdout.split('\n').filter(ref => DEFAULT_BRANCH_REF.test(ref)) : null
}

const isAncestor = async ($: EngineInterface, older: string, newer: string): Promise<boolean> =>
  (await runArgv($, ['git', 'merge-base', '--is-ancestor', older, newer])).exitCode === 0

const mergeBaseOf = async ($: EngineInterface, a: string, b: string): Promise<string> => {
  const base = await runArgv($, ['git', 'merge-base', a, b])
  return base.exitCode === 0 ? base.stdout.trim() : ''
}

const isSupersededByDefaultBranch = async ($: EngineInterface, commit: string): Promise<boolean> => {
  const refs = await defaultBranchRefs($)
  if (refs === null) return true
  for (const ref of refs) {
    if (await isAncestor($, commit, ref)) return true
    const base = await mergeBaseOf($, ref, 'HEAD')
    if (base && !(await isAncestor($, base, commit))) return true
  }
  return false
}

const createdInSession = async ($: EngineInterface, remotes: RemoteRepo[], why: string): Promise<Resolved | null> => {
  const branch = await currentBranch($)
  const record = createdFor(await readCreations($), branch, remotes)
  if (!record || !(await isStillBranchTip($, branch, record))) return null
  if (await isSupersededByDefaultBranch($, record.commit)) return null
  return { ok: true, url: record.url, fallbackReason: why }
}

const updateCreations = async ($: EngineInterface, change: (records: Creation[]) => Creation[]): Promise<void> => {
  for (let attempt = 0; attempt < STORE_WRITE_ATTEMPTS; attempt++) {
    const { value, version } = await $.store.get(CREATIONS_KEY, { isVersioned: true })
    const { isSet } = await $.store.set(CREATIONS_KEY, change(asCreations(value)), { ifVersion: version })
    if (isSet) return
  }
}

const branchOfCreation = async ($: EngineInterface, call: CreateCall, before: string): Promise<string | null> => {
  if (call.head) return call.head
  return before && (await currentBranch($)) === before ? before : null
}

const recordCreation = async ($: EngineInterface, call: CreateCall, before: string, output: string): Promise<void> => {
  const link = onlyPullRequestIn(output)
  if (!link) return
  const branch = await branchOfCreation($, call, before)
  const commit = branch ? await commitOf($, `refs/heads/${branch}`) : ''
  const reflog = branch ? await reflogOf($, branch) : null
  if (!branch || !commit || !reflog) return
  const creation = { host: link.host, path: link.path, branch, commit, reflogLength: reflog.length, url: link.url }
  await updateCreations($, records => withCreation(records, creation))
}

const forgetUnattributedCreation = async ($: EngineInterface, before: string, output: string): Promise<void> => {
  const link = onlyPullRequestIn(output)
  if (!link) return
  const branches = [before, await currentBranch($)].filter(Boolean)
  await updateCreations($, records => withoutBranches(records, link, branches))
}

const forgetRepoOfSubagentCreation = async ($: EngineInterface, output: string): Promise<void> => {
  const link = onlyPullRequestIn(output)
  if (link) await updateCreations($, records => withoutRepo(records, link))
}

const outputOf = (result: unknown): string => {
  const { stdout, stderr } = (result ?? {}) as { stdout?: unknown; stderr?: unknown }
  return [stdout, stderr].filter((part): part is string => typeof part === 'string').join('\n')
}

const resolveUrl = async ($: EngineInterface, target: string | null): Promise<Resolved> => {
  if (target && isPullRequestUrl(target)) return { ok: true, url: target }
  const checkout = await readCheckout($)
  if (!checkout.ok) return checkout
  const asked = await askForge($, target, checkout.origin)
  if (asked.ok || asked.isDefinitive || target) return asked
  return (await createdInSession($, checkout.remotes, asked.message)) ?? asked
}

const failed = (text: string): Answer => ({ ok: false, text: oneLine(text) })

const openPullRequest = async ($: EngineInterface, args: string): Promise<Answer> => {
  const parsed = parseTarget(args)
  if (!parsed.ok) return failed(parsed.message)
  const resolved = await resolveUrl($, parsed.target)
  if (!resolved.ok) return failed(resolved.message)
  const opened = await runArgv($, openUrlArgv(resolved.url), BROWSER_TIMEOUT_MS)
  if (opened.exitCode !== 0) return failed(`cannot open ${resolved.url}: ${reasonOf(opened)}`)
  const source = resolved.fallbackReason ? ` (recorded when it was created; ${oneLine(resolved.fallbackReason)})` : ''
  return { ok: true, text: `Opened ${resolved.url}${source}` }
}

const FAILED_EXIT_CODE = 1

const commandResult = ({ ok, text }: Answer) => ({
  text,
  isTextDisplayOnly: true as const,
  ...(ok ? {} : { exitCode: FAILED_EXIT_CODE })
})

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: "Open this branch's pull request, or a given one, in the browser",
      argumentHint: '[pr url or number]'
    })
    return next(e)
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (!hasCreateCall(e.command)) return next(e)
    if (e.agentId !== undefined) {
      const ran = await next(e)
      if (ran.deny === undefined && !ran.isError) await forgetRepoOfSubagentCreation($, outputOf(ran.result))
      return ran
    }
    const call = createCallOf(e.command)
    const before = await currentBranch($)
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    const output = outputOf(ran.result)
    await (call ? recordCreation($, call, before, output) : forgetUnattributedCreation($, before, output))
    return ran
  }).catch(($, e, next) => next(e))

  on('command.run', { command: COMMAND }, async ($, e) => commandResult(await openPullRequest($, e.args))).catch(
    ($, e, next) => commandResult(failed(`could not open the pull request: ${next.error.message ?? next.error.kind}`))
  )
}
