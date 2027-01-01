#!/usr/bin/env node
import { realpathSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { text } from 'stream/consumers'

const PASSIVE_TYPES = ['status', 'heartbeat']
const PRESSING_PRIORITIES = ['high', 'urgent']
const LONG_BODY = 8_000
const LONG_BODY_PREVIEW = 2_000

export const needsAction = ({ type, thread_id: thread, priority }) =>
  !PASSIVE_TYPES.includes(type) || Boolean(thread) || PRESSING_PRIORITIES.includes(priority)

export const format = ({ id, type, priority, from_handle: from, to_handle: to, subject, body, payload }) => {
  const answerAs = /^(?:run|dispatch):/.test(to) ? '' : ` --from ${to}`
  const pressing = PRESSING_PRIORITIES.includes(priority) ? `, ${priority}` : ''
  return [
    `From ${from} (${type}${pressing}): ${subject}`,
    body,
    payload && `Payload: ${payload}`,
    `Reply only if it needs an answer: orca orchestration reply --id ${id}${answerAs} --body '...'`,
    '\n'
  ]
    .filter(Boolean)
    .join('\n')
}

const fileName = (message, index, isAnnounced) => {
  const order = [String(message.created_at ?? '').replace(/\W/g, ''), String(index).padStart(3, '0')].join('-')
  return `mail-${order}-${message.id}-${isAnnounced || needsAction(message) ? 'wake' : 'wait'}`
}

const filesFor = (mailbox, message, name) => {
  const body = message.body ?? ''
  if (body.length <= LONG_BODY) return [{ name, content: format(message) }]
  const long = `long-${message.id}.txt`
  const preview = `${body.slice(0, LONG_BODY_PREVIEW)}\n[Cut here. Read the full message in ${join(mailbox, long)}]`
  return [
    { name: long, content: body },
    { name, content: format({ ...message, body: preview }) }
  ]
}

const main = async (mailbox, announced) => {
  const { result } = JSON.parse(await text(process.stdin))
  const messages = result?.messages ?? []
  const files = messages.flatMap((message, index) => filesFor(mailbox, message, fileName(message, index, Boolean(announced))))
  for (const { name, content } of files) {
    const draft = join(mailbox, `draft-${name}`)
    writeFileSync(draft, content)
    renameSync(draft, join(mailbox, name))
  }
}

if (realpathSync(process.argv[1] ?? '.') === import.meta.filename) await main(process.argv[2], process.argv[3])
