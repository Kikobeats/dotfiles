import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Pending, Plan, TabRow, View } from '../types'
import { linkedTitle, reviewUrlsIn, tabsIn, treeOf } from './tree'

const COMMAND = 'mission-control'
const PANE = { id: 'pending', title: 'Mission control' } as const
const POLL_MS = 2000
const TREE_POLL_MS = 10_000
const ORCA_TIMEOUT_MS = 5000
const ORCA_LIST_LIMIT = '10000'
const UNNAMED_TAB = 'tab'
const EMPTY_TEXT = 'Nothing tracked in this chat yet.'
const FAILED_EXIT_CODE = 1
const TRANSCRIPT_HEAD_BYTES = 256 * 1024
const REVIEW_PROMPT = /^\s*(?:<command-message>(?:microlink-)?loop-review<\/command-message>\s*<command-name>\/(?:microlink-)?loop-review<\/command-name>(?:\s*<command-args>[\s\S]*<\/command-args>)?\s*$|\/(?:microlink-)?loop-review(?:\s|$))/
const PREAMBLE_PROMPT = /^\s*<(?:local-command|command-name>|bash-|task-notification>)/
const HUMAN_ORIGIN = 'human'

const NO_TRANSCRIPT = { transcriptPath: '' } as const

const NOTHING: Pending = { sessionId: '', mtimeMs: null, size: 0, text: '', openedSessions: [] }
const list = atom({ plugin: 'pending-panel', key: 'list' } as const, NOTHING, { shape: 'pending-3' })

const NO_ROWS: readonly TabRow[] = []
const tree = atom({ plugin: 'pending-panel', key: 'tree' } as const, NO_ROWS, { shape: 'tree-2' })

const NO_PLAN: Plan = { sessionId: '', text: '' }
const plan = atom({ plugin: 'pending-panel', key: 'plan' } as const, NO_PLAN, { shape: 'plan-1' })
const view = atom({ plugin: 'pending-panel', key: 'view' } as const, 'goal' as View)

const VIEWS: readonly { id: View; label: string }[] = [
  { id: 'goal', label: 'Goal' },
  { id: 'plan', label: 'Plan' }
]

const FENCE_OR_TITLE = /^( {0,3}(`{3,}(?![^`\n]*`)|~{3,})[\s\S]*?(?:^ {0,3}\2[`~]*[ \t]*\r?$|(?![\s\S])))|^# +([^\r\n]+)/gm

const upright = (markdown: string): string =>
  markdown.replace(FENCE_OR_TITLE, (_, fence?: string, __?: string, title?: string) => fence ?? `**${title?.replaceAll('**', '')}**`)

const isMissing = (error: unknown): boolean => /\bENOENT\b/.test(String(error))

const hasContent = (pending: Pending): boolean => pending.text.trim().length > 0

const sameFile = (a: Pending, b: { sessionId: string; mtimeMs: number | null; size: number }): boolean =>
  a.sessionId === b.sessionId && a.mtimeMs === b.mtimeMs && a.size === b.size

const configDir = async ($: EngineInterface): Promise<string | null> => {
  const configured = await $.env.get('CLAUDE_CONFIG_DIR')
  if (configured) return configured
  const home = await $.env.get('HOME')
  return home ? `${home}/.claude` : null
}

const readPending = async ($: EngineInterface, shown: Pending): Promise<Pending> => {
  const sessionId = await $.session.id()
  const absent: Pending = { ...NOTHING, sessionId, openedSessions: shown.openedSessions }
  const dir = await configDir($)
  if (!sessionId || !dir) return absent
  const path = `${dir}/pending/${sessionId}.md`
  try {
    const stat = await $.fs.stat(path)
    if (stat.kind !== 'file') return absent
    if (sameFile(shown, { sessionId, mtimeMs: stat.mtimeMs, size: stat.size })) return shown
    return {
      sessionId,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      text: await $.fs.read(path),
      openedSessions: shown.openedSessions
    }
  } catch (error) {
    if (isMissing(error)) return absent
    return shown.sessionId === sessionId ? shown : absent
  }
}

type TranscriptEntry = { type?: string; isMeta?: boolean; origin?: { kind?: string }; message?: { content?: unknown } }

const parseEntry = (line: string): TranscriptEntry => {
  try {
    return JSON.parse(line) ?? {}
  } catch {
    return {}
  }
}

const promptTextOf = ({ message }: TranscriptEntry): string => {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.flatMap(block => (typeof block?.text === 'string' ? [block.text] : [])).join('\n')
}

const firstPromptIn = (head: string): string | null => {
  for (const line of head.split('\n')) {
    const entry = parseEntry(line)
    const text = promptTextOf(entry)
    if (entry.type !== 'user' || entry.isMeta || (entry.origin?.kind !== HUMAN_ORIGIN && (!text || PREAMBLE_PROMPT.test(text)))) continue
    return text
  }
  return null
}

type SessionKind = 'review' | 'chat'

const transcriptNameOf = (path: string): string => path.split(/[\\/]/).pop() ?? ''

const sessionKindOf = async ($: EngineInterface, known: Map<string, SessionKind>, sessionId: string): Promise<SessionKind | null> => {
  const cached = known.get(sessionId)
  if (cached) return cached
  const { transcriptPath } = await $.session.info().catch(() => NO_TRANSCRIPT)
  if (!transcriptPath) return 'chat'
  if (transcriptNameOf(transcriptPath) !== `${sessionId}.jsonl`) return null
  const head = await $.fs.read(transcriptPath, { offset: 0, length: TRANSCRIPT_HEAD_BYTES }).catch(() => null)
  const prompt = head === null ? null : firstPromptIn(head)
  if (prompt === null) return 'chat'
  const kind: SessionKind = REVIEW_PROMPT.test(prompt) ? 'review' : 'chat'
  known.set(sessionId, kind)
  return kind
}

const withoutOpened =
  (sessionId: string) =>
  (state: Pending): Pending => ({ ...state, openedSessions: state.openedSessions.filter(opened => opened !== sessionId) })

const sync = async ($: EngineInterface, autoOpen: boolean, known: Map<string, SessionKind>): Promise<Pending> => {
  const shown = await read($, list)
  const pending = await readPending($, shown)
  const isUnopened = hasContent(pending) && !shown.openedSessions.includes(pending.sessionId)
  const mayAutoOpen = isUnopened && known.get(pending.sessionId) !== 'review'
  if (autoOpen && sameFile(shown, pending) && !mayAutoOpen) return pending
  const isFirstList = isUnopened && (!autoOpen || (await sessionKindOf($, known, pending.sessionId)) === 'chat')
  if (pending.sessionId !== (await $.session.id())) return shown
  const next: Pending = isFirstList
    ? { ...pending, openedSessions: [...shown.openedSessions, pending.sessionId] }
    : pending
  if (isFirstList || !sameFile(shown, pending)) await update($, list, () => next)
  if (!autoOpen || !isFirstList) return next
  if (pending.sessionId !== (await $.session.id())) {
    await update($, list, withoutOpened(pending.sessionId))
    return pending
  }
  await $.ui.open(PANE)
  return next
}

const reviewRecords = async ($: EngineInterface): Promise<string[]> => {
  const home = await $.env.get('HOME')
  const dir = (await $.env.get('ORCA_TABS_STATE_DIR')) || (home && `${home}/.cache/orca-tabs`)
  if (!dir) return []
  const entries = await $.fs.list(`${dir}/reviews`).catch(() => [])
  const claims = entries.filter(({ name, kind }) => kind === 'file' && name.endsWith('.json'))
  return Promise.all(claims.map(({ name }) => $.fs.read(`${dir}/reviews/${name}`).catch(() => '')))
}

const switchTo = async ($: EngineInterface, handle: string): Promise<void> => {
  const switched = await $.process.run(['orca', 'terminal', 'switch', '--terminal', handle], { timeoutMs: ORCA_TIMEOUT_MS }).catch(() => null)
  if (switched?.exitCode !== 0) $.ui.status('pending-panel: that tab could not be opened')
}

const syncTree = async ($: EngineInterface): Promise<void> => {
  const self = await $.env.get('ORCA_TERMINAL_HANDLE')
  const dir = await configDir($)
  if (!self || !dir) return
  const listed = await $.process.run(['orca', 'terminal', 'list', '--limit', ORCA_LIST_LIMIT, '--json'], { timeoutMs: ORCA_TIMEOUT_MS })
  if (listed.exitCode !== 0) return
  const tabs = tabsIn(listed.stdout)
  const links = await Promise.all(
    tabs.map(async ({ handle }) => [handle, (await $.fs.read(`${dir}/tabs/${handle}`).catch(() => '')).trim()] as const)
  )
  const next = treeOf(tabs, new Map(links), self, reviewUrlsIn(await reviewRecords($)))
  if (JSON.stringify(next) !== JSON.stringify(await read($, tree))) await update($, tree, () => next)
}

const planPaths = (dir: string, sessionId: string): string[] => [
  `${dir}/pending/${sessionId}.plan.md`,
  `${dir}/plans/${sessionId}-drafts/plan-for-review.md`
]

const readPlan = async ($: EngineInterface, paths: readonly string[]): Promise<string> => {
  for (const path of paths) {
    if (await $.fs.exists(path).catch(() => false)) return (await $.fs.read(path).catch(() => '')).trim()
  }
  return ''
}

const syncPlan = async ($: EngineInterface): Promise<void> => {
  const sessionId = (await read($, list)).sessionId
  const dir = await configDir($)
  if (!sessionId || !dir) return
  const next: Plan = { sessionId, text: await readPlan($, planPaths(dir, sessionId)) }
  const shown = await read($, plan)
  if (next.text !== shown.text || (next.text && next.sessionId !== shown.sessionId)) await update($, plan, () => next)
}

type Lane = { tail: Promise<unknown> }

type SyncQueue = Lane & {
  isPollQueued: boolean
  known: Map<string, SessionKind>
}

const enqueue = <T,>(queue: Lane, task: () => Promise<T>): Promise<T> => {
  const next = queue.tail.then(task)
  queue.tail = next.catch(() => {})
  return next
}

const poll = ($: EngineInterface, queue: SyncQueue): void => {
  if (queue.isPollQueued) return
  queue.isPollQueued = true
  void enqueue(queue, async () => {
    queue.isPollQueued = false
    await sync($, true, queue.known)
  })
}

export const register: Register = on => {
  const queue: SyncQueue = { tail: Promise.resolve(), isPollQueued: false, known: new Map() }
  const treeLane: Lane = { tail: Promise.resolve() }
  let timer: Timer | null = null
  let treeTimer: Timer | null = null

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: COMMAND, description: "Show this chat's list, tabs and plan in a panel on the right" }).catch(() => {})
    if (e.isInteractive) {
      timer?.cancel()
      poll($, queue)
      timer = $.clock.every(POLL_MS, () => poll($, queue))
      treeTimer?.cancel()
      const refresh = (): void => {
        void enqueue(treeLane, () => syncTree($)).catch(() => {})
        void enqueue(queue, () => syncPlan($)).catch(() => {})
      }
      refresh()
      treeTimer = $.clock.every(TREE_POLL_MS, refresh)
    }
    return next(e)
  })

  on('tool.call', { tool: 'ExitPlanMode' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    try {
      const { plan: approved, isAgent } = ran.result as { plan?: string | null; isAgent?: boolean }
      const dir = await configDir($)
      if (approved && !isAgent && dir) {
        await $.fs.write(`${dir}/pending/${await $.session.id()}.plan.md`, approved)
        await enqueue(queue, () => syncPlan($))
      }
    } catch (error) {
      $.ui.status(`pending-panel: could not keep the plan: ${error}`)
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('command.run', { command: COMMAND }, async $ => {
    await enqueue(treeLane, () => syncTree($)).catch(() => {})
    const pending = await enqueue(queue, () => sync($, false, queue.known))
    await enqueue(queue, () => syncPlan($)).catch(() => {})
    const opened = await $.ui.open(PANE)
    if (!opened.isPlaced) return { text: opened.reason, isTextDisplayOnly: true as const }
    return { text: hasContent(pending) ? 'Mission control opened.' : EMPTY_TEXT, isTextDisplayOnly: true as const }
  }).catch((_, __, next) => ({
    text: `${COMMAND}: ${next.error.message ?? next.error.kind}`,
    isTextDisplayOnly: true as const,
    exitCode: FAILED_EXIT_CODE
  }))

  on('ui.render', { component: 'Pane', requestId: PANE.id }, async ($, e) => {
    const { Box, Button, Link, Markdown, Text } = $.ui.resolve(e)
    const pending = await read($, list)
    const isCurrentChat = pending.sessionId === (await $.session.id())
    const listText = isCurrentChat && hasContent(pending) ? pending.text : ''
    const rows = await read($, tree)
    const followed = await read($, plan)
    const planText = followed.sessionId === (await $.session.id()) ? followed.text : ''
    if (!listText && !planText && rows.length === 0) return <Text dimColor>{EMPTY_TEXT}</Text>
    const shown = planText ? await read($, view) : 'goal'
    const switcher = planText && (
      <Box flexDirection="row" marginBottom={1}>
        {VIEWS.map(({ id, label }) =>
          id === shown ? <Text bold inverse>[ {label} ]</Text> : <Button key={id} plain label={`[ ${label} ]`} onPress={() => update($, view, () => id)} />
        )}
      </Box>
    )
    if (shown === 'plan') {
      return (
        <Box flexDirection="column">
          {switcher}
          <Markdown text={upright(planText)} />
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        {switcher}
        {listText && <Markdown text={upright(listText)} />}
        {rows.length > 0 && (
          <Box marginTop={1} marginBottom={1}>
            <Text bold>Tabs</Text>
          </Box>
        )}
        {rows.map(({ handle, lead, title, isSelf, url }) => {
          const linked = linkedTitle(title, url)
          const { ref } = linked
          const name = linked.name || UNNAMED_TAB
          return (
            <Box flexDirection="row">
              <Text dimColor>{lead}</Text>
              {!isSelf && <Button key={handle} plain label={name} onPress={() => switchTo($, handle)} />}
              {isSelf && <Text bold>{name}</Text>}
              {ref && <Text> </Text>}
              {ref && <Link href={url} label={ref} />}
              {isSelf && <Text bold> ← this chat</Text>}
            </Box>
          )
        })}
      </Box>
    )
  })
}
