import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

const CONFIG = '/config'
const CHAT = 'chat-1'
const OTHER_CHAT = 'chat-2'
const POLL_MS = 2000
const EMPTY = /Nothing tracked in this chat yet/

const fileOf = (sessionId: string) => `${CONFIG}/pending/${sessionId}.md`

const PANE = {
  plugin: 'pending-panel',
  component: 'Pane',
  requestId: 'pending',
  props: {
    title: 'Pending',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {}
  }
} as const

const hostOf = (on: On, env: Record<string, string> = { CLAUDE_CONFIG_DIR: CONFIG }) => {
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const host = {
    sessionId: CHAT,
    opened: 0,
    reads: 0,
    clock: mock.clock(on),
    save: (path: string, text: string) => files.set(path, { text, mtimeMs: (files.get(path)?.mtimeMs ?? 0) + 1 }),
    remove: (path: string) => files.delete(path)
  }
  on('command.register', () => ({ value: { command: 'pending' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: host.sessionId }))
  on('env.get', (_, e) => ({ value: env[e.name] }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.stat', (_, e) => ({
    value: { kind: 'file' as const, size: 1, isLink: false, mtimeMs: files.get(e.path)?.mtimeMs ?? 0 }
  }))
  on('fs.read', (_, e) => {
    host.reads++
    return { value: files.get(e.path)?.text ?? '' }
  })
  on('ui.open', () => {
    host.opened++
    return { value: { isPlaced: true as const } }
  })
  return host
}

const start = ($: Engine, isInteractive = true) =>
  $.session.start({ cwd: '/repo', surface: isInteractive ? 'terminal' : null, isInteractive })

const shows = async ($: Engine, words: RegExp) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const found = (await ui.find({ type: 'Markdown', text: words })) ?? (await ui.find({ type: 'Text', text: words }))
  await ui.unmount()
  return found !== undefined
}

describe('the panel', () => {
  test('stays closed until this chat has a list, then opens by itself', async ($, on) => {
    const host = hostOf(on)
    await start($)
    await host.clock.advance(POLL_MS)
    expect(host.opened).toBe(0)
    host.save(fileOf(CHAT), '# Ship the panel')
    await host.clock.advance(POLL_MS)
    expect(host.opened).toBe(1)
    expect(await shows($, /Ship the panel/)).toBe(true)
  })

  test('opens at once when a resumed chat already has a list', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), '# Resumed')
    await start($)
    await host.clock.advance(0)
    expect(host.opened).toBe(1)
  })

  test('follows an edit without opening again, so one you closed stays closed', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), 'first')
    await start($)
    await host.clock.advance(POLL_MS)
    host.save(fileOf(CHAT), 'second')
    await host.clock.advance(POLL_MS)
    expect(await shows($, /second/)).toBe(true)
    expect(host.opened).toBe(1)
  })

  test('reads the file only when it changed', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), 'same')
    await start($)
    await host.clock.advance(POLL_MS * 5)
    expect(host.reads).toBe(1)
  })

  test('never shows another chat, also after /clear starts a new one', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), 'mine')
    await start($)
    await host.clock.advance(POLL_MS)
    host.sessionId = OTHER_CHAT
    await host.clock.advance(POLL_MS)
    expect(await shows($, /mine/)).toBe(false)
    expect(await shows($, EMPTY)).toBe(true)
  })

  test('empties when the list is deleted', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), 'gone soon')
    await start($)
    await host.clock.advance(POLL_MS)
    host.remove(fileOf(CHAT))
    await host.clock.advance(POLL_MS)
    expect(await shows($, EMPTY)).toBe(true)
  })

  test('reads ~/.claude when no configuration folder is set', async ($, on) => {
    const host = hostOf(on, { HOME: '/home/me' })
    host.save(`/home/me/.claude/pending/${CHAT}.md`, 'default folder')
    await start($)
    await host.clock.advance(POLL_MS)
    expect(await shows($, /default folder/)).toBe(true)
  })

  test('does nothing in a headless run', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), 'headless')
    await start($, false)
    await host.clock.advance(POLL_MS)
    expect(host.opened).toBe(0)
    expect(host.reads).toBe(0)
  })
})

describe('/pending', () => {
  test('reopens the panel on the latest list', async ($, on) => {
    const host = hostOf(on)
    await start($)
    host.save(fileOf(CHAT), 'fresh')
    const answer = await $.command.run({ command: 'pending', args: '' })
    expect(answer.text).toBe('Pending panel opened.')
    expect(host.opened).toBeGreaterThan(0)
    expect(await shows($, /fresh/)).toBe(true)
  })

  test('says so when nothing is tracked', async ($, on) => {
    hostOf(on)
    await start($)
    const answer = await $.command.run({ command: 'pending', args: '' })
    expect(answer.text).toMatch(EMPTY)
  })
})
