import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Pending } from '../types'

const COMMAND = 'pending'
const PANE = { id: 'pending', title: 'Pending' } as const
const POLL_MS = 2000
const ABSENT = 0
const EMPTY_TEXT = 'Nothing tracked in this chat yet.'

const NOTHING: Pending = { sessionId: '', mtimeMs: ABSENT, text: '' }
const list = atom({ plugin: 'pending-panel', key: 'list' } as const, NOTHING, { shape: 'pending-1' })

const configDir = async ($: EngineInterface): Promise<string> =>
  (await $.env.get('CLAUDE_CONFIG_DIR')) || `${await $.env.get('HOME')}/.claude`

const readPending = async ($: EngineInterface, shown: Pending): Promise<Pending> => {
  const sessionId = await $.session.id()
  const path = `${await configDir($)}/pending/${sessionId}.md`
  if (!(await $.fs.exists(path))) return { ...NOTHING, sessionId }
  const { mtimeMs } = await $.fs.stat(path)
  const isUnchanged = shown.sessionId === sessionId && shown.mtimeMs === mtimeMs
  return isUnchanged ? shown : { sessionId, mtimeMs, text: await $.fs.read(path) }
}

const refresh = async ($: EngineInterface): Promise<void> => {
  const shown = await read($, list)
  const pending = await readPending($, shown)
  if (pending.sessionId === shown.sessionId && pending.mtimeMs === shown.mtimeMs) return
  await update($, list, () => pending)
  const isFirstList = pending.mtimeMs !== ABSENT && (shown.mtimeMs === ABSENT || shown.sessionId !== pending.sessionId)
  if (isFirstList) await $.ui.open(PANE)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: COMMAND, description: "Show this chat's pending list in a panel on the right" })
    if (e.isInteractive) {
      void refresh($)
      $.clock.every(POLL_MS, () => refresh($))
    }
    return next(e)
  })

  on('command.run', { command: COMMAND }, async $ => {
    await refresh($)
    await $.ui.open(PANE)
    const { mtimeMs } = await read($, list)
    return { text: mtimeMs === ABSENT ? EMPTY_TEXT : 'Pending panel opened.', isTextDisplayOnly: true as const }
  })

  on('ui.render', { component: 'Pane', requestId: PANE.id }, async ($, e) => {
    const { Markdown, Text } = $.ui.resolve(e)
    const { text } = await read($, list)
    return text.trim() ? <Markdown text={text} /> : <Text dimColor>{EMPTY_TEXT}</Text>
  })
}
