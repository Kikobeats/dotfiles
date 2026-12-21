import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Pending } from '../types'

const COMMAND = 'pending'
const PANE = { id: 'pending', title: 'Pending' } as const
const POLL_MS = 2000
const EMPTY_TEXT = 'Nothing tracked in this chat yet.'
const FAILED_EXIT_CODE = 1
const TRANSCRIPT_HEAD_BYTES = 256 * 1024
const REVIEW_PROMPT = /^\s*(?:<command-message>(?:microlink-)?loop-review<\/command-message>\s*<command-name>\/(?:microlink-)?loop-review<\/command-name>(?:\s*<command-args>[\s\S]*<\/command-args>)?\s*$|\/(?:microlink-)?loop-review(?:\s|$))/
const PREAMBLE_PROMPT = /^\s*<(?:local-command|command-name>|bash-|task-notification>)/
const HUMAN_ORIGIN = 'human'

const NOTHING: Pending = { sessionId: '', mtimeMs: null, size: 0, text: '', openedSessions: [] }
const list = atom({ plugin: 'pending-panel', key: 'list' } as const, NOTHING, { shape: 'pending-3' })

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
    if (entry.type !== 'user' || entry.isMeta || !text || (entry.origin?.kind !== HUMAN_ORIGIN && PREAMBLE_PROMPT.test(text))) continue
    return text
  }
  return null
}

type SessionKind = 'review' | 'chat'

const transcriptNameOf = (path: string): string => path.split(/[\\/]/).pop() ?? ''

const readTranscriptKind = async ($: EngineInterface, transcriptPath: string, sessionId: string): Promise<SessionKind | null> => {
  if (transcriptNameOf(transcriptPath) !== `${sessionId}.jsonl`) return null
  try {
    const { size } = await $.fs.stat(transcriptPath)
    const isWholeFile = size <= TRANSCRIPT_HEAD_BYTES
    const head = await $.fs.read(transcriptPath, { offset: 0, length: Math.min(size, TRANSCRIPT_HEAD_BYTES) })
    const prompt = firstPromptIn(head)
    if (prompt !== null) return REVIEW_PROMPT.test(prompt) ? 'review' : 'chat'
    return isWholeFile ? null : 'chat'
  } catch {
    return 'chat'
  }
}

const sessionKindOf = async ($: EngineInterface, known: Map<string, SessionKind>, sessionId: string): Promise<SessionKind | null> => {
  const cached = known.get(sessionId)
  if (cached) return cached
  const { transcriptPath } = await $.session.info()
  if (!transcriptPath) return 'chat'
  const kind = await readTranscriptKind($, transcriptPath, sessionId)
  if (kind) known.set(sessionId, kind)
  return kind
}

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
  if (autoOpen && isFirstList) await $.ui.open(PANE)
  return next
}

type SyncQueue = {
  tail: Promise<unknown>
  isPollQueued: boolean
  known: Map<string, SessionKind>
}

const enqueue = <T,>(queue: SyncQueue, task: () => Promise<T>): Promise<T> => {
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
  let timer: Timer | null = null

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: COMMAND, description: "Show this chat's pending list in a panel on the right" }).catch(() => {})
    if (e.isInteractive) {
      timer?.cancel()
      poll($, queue)
      timer = $.clock.every(POLL_MS, () => poll($, queue))
    }
    return next(e)
  })

  on('command.run', { command: COMMAND }, async $ => {
    const pending = await enqueue(queue, () => sync($, false, queue.known))
    const opened = await $.ui.open(PANE)
    if (!opened.isPlaced) return { text: opened.reason, isTextDisplayOnly: true as const }
    return { text: hasContent(pending) ? 'Pending panel opened.' : EMPTY_TEXT, isTextDisplayOnly: true as const }
  }).catch((_, __, next) => ({
    text: `${COMMAND}: ${next.error.message ?? next.error.kind}`,
    isTextDisplayOnly: true as const,
    exitCode: FAILED_EXIT_CODE
  }))

  on('ui.render', { component: 'Pane', requestId: PANE.id }, async ($, e) => {
    const { Markdown, Text } = $.ui.resolve(e)
    const pending = await read($, list)
    return hasContent(pending) ? <Markdown text={pending.text} /> : <Text dimColor>{EMPTY_TEXT}</Text>
  })
}
