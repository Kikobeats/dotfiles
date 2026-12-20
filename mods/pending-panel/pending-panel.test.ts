import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

const CONFIG = '/config'
const CHAT = 'chat-1'
const OTHER_CHAT = 'chat-2'
const POLL_MS = 2000
const EMPTY = /Nothing tracked in this chat yet/

const fileOf = (sessionId: string) => `${CONFIG}/pending/${sessionId}.md`

type Entry = { text: string; mtimeMs: number; kind: 'file' | 'dir' | 'other' }
type OpenReply = { isPlaced: true } | { isPlaced: false; reason: string } | { deny: string }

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
  const files = new Map<string, Entry>()
  const host = {
    sessionId: CHAT,
    opened: 0,
    reads: 0,
    stats: 0,
    registered: [] as string[],
    denyRegister: null as string | null,
    openReply: { isPlaced: true } as OpenReply,
    onStat: null as ((path: string) => { deny: string } | null) | null,
    onRead: null as ((path: string) => Promise<{ value: string } | { deny: string }> | { deny: string } | null) | null,
    clock: mock.clock(on),
    save: (path: string, text: string, mtimeMs?: number) =>
      files.set(path, { text, kind: 'file', mtimeMs: mtimeMs ?? (files.get(path)?.mtimeMs ?? 0) + 1 }),
    saveKind: (path: string, kind: 'dir' | 'other') =>
      files.set(path, { text: '', kind, mtimeMs: (files.get(path)?.mtimeMs ?? 0) + 1 }),
    remove: (path: string) => files.delete(path)
  }
  on('command.register', (_, e) => {
    if (host.denyRegister) return { deny: host.denyRegister }
    host.registered.push(e.name)
    return { value: { command: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: host.sessionId }))
  on('env.get', (_, e) => ({ value: env[e.name] }))
  on('fs.stat', (_, e) => {
    host.stats++
    const override = host.onStat?.(e.path)
    if (override) return override
    const entry = files.get(e.path)
    if (!entry) return { deny: `$.fs.stat failed: ENOENT: ${e.path}` }
    return {
      value: {
        kind: entry.kind,
        size: entry.kind === 'file' ? new TextEncoder().encode(entry.text).byteLength : 0,
        isLink: false,
        mtimeMs: entry.mtimeMs
      }
    }
  })
  on('fs.read', async (_, e) => {
    host.reads++
    const override = await host.onRead?.(e.path)
    if (override) return override
    const entry = files.get(e.path)
    if (!entry) return { deny: `$.fs.read failed: ENOENT: ${e.path}` }
    if (entry.kind !== 'file') return { deny: `$.fs.read failed: EISDIR: ${e.path}` }
    return { value: entry.text }
  })
  on('ui.open', () => {
    host.opened++
    if ('deny' in host.openReply) return host.openReply
    return { value: host.openReply }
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
  test('registers /pending and forwards session.start', async ($, on) => {
    const host = hostOf(on)
    const started = await start($)
    expect(started).toEqual({ cwd: '/repo' })
    expect(host.registered).toEqual(['pending'])
  })

  test('still polls and opens when /pending is already taken by another command', async ($, on) => {
    const host = hostOf(on)
    host.denyRegister = 'taken'
    host.save(fileOf(CHAT), '# Taken')
    const started = await start($)
    await host.clock.advance(0)
    expect(started).toEqual({ cwd: '/repo' })
    expect(host.opened).toBe(1)
    expect(await shows($, /Taken/)).toBe(true)
  })

  test('stays closed until this chat has a non-empty list, then opens by itself', async ($, on) => {
    const host = hostOf(on)
    await start($)
    await host.clock.advance(POLL_MS)
    expect(host.opened).toBe(0)
    host.save(fileOf(CHAT), '   \n\t  ')
    await host.clock.advance(POLL_MS)
    expect(host.opened).toBe(0)
    expect(await shows($, EMPTY)).toBe(true)
    host.save(fileOf(CHAT), '# Ship the panel')
    await host.clock.advance(POLL_MS)
    expect(host.opened).toBe(1)
    expect(await shows($, /Ship the panel/)).toBe(true)
  })

  test('opens at once when a resumed chat already has a list, even at epoch mtime 0', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), '# Resumed', 0)
    await start($)
    await host.clock.advance(0)
    expect(host.opened).toBe(1)
    expect(await shows($, /Resumed/)).toBe(true)
  })

  test('follows an edit without opening again, including a same-millisecond size change', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), 'first', 10)
    await start($)
    await host.clock.advance(POLL_MS)
    host.save(fileOf(CHAT), 'second version', 10)
    await host.clock.advance(POLL_MS)
    expect(await shows($, /second version/)).toBe(true)
    expect(host.opened).toBe(1)

    host.save(fileOf(CHAT), 'third version', 11)
    await host.clock.advance(POLL_MS)
    expect(await shows($, /third version/)).toBe(true)
    expect(host.opened).toBe(1)
  })

  test('reads and writes state only when the file changed', async ($, on) => {
    const host = hostOf(on)
    let stateWrites = 0
    on('state.set', (_, e, next) => {
      stateWrites++
      return next(e)
    })
    host.save(fileOf(CHAT), 'same')
    await start($)
    await host.clock.advance(POLL_MS * 5)
    expect(host.reads).toBe(1)
    expect(stateWrites).toBe(1)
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

  test('does not reopen the panel when returning to a chat that already opened it', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), 'mine')
    await start($)
    await host.clock.advance(POLL_MS)
    expect(host.opened).toBe(1)

    host.sessionId = OTHER_CHAT
    await host.clock.advance(POLL_MS)
    expect(await shows($, EMPTY)).toBe(true)

    host.sessionId = CHAT
    await host.clock.advance(POLL_MS)
    expect(await shows($, /mine/)).toBe(true)
    expect(host.opened).toBe(1)
  })

  test('discards a refresh result when the session changes during file reads', async ($, on) => {
    const host = hostOf(on)
    await start($)
    await host.clock.advance(0)

    let releaseRead!: () => void
    const reading = new Promise<void>(resolve => {
      releaseRead = resolve
    })
    host.save(fileOf(CHAT), 'stale')
    host.onRead = async () => {
      await reading
      return { value: 'stale' }
    }

    await host.clock.advance(POLL_MS)
    host.sessionId = OTHER_CHAT
    releaseRead()
    await host.clock.advance(0)

    expect(host.opened).toBe(0)
    expect(await shows($, /stale/)).toBe(false)
    expect(await shows($, EMPTY)).toBe(true)
  })

  test('loads and opens the other chat when switching to one with the same mtime and size', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), 'aaaa', 5)
    host.save(fileOf(OTHER_CHAT), 'bbbb', 5)
    await start($)
    await host.clock.advance(POLL_MS)
    expect(host.opened).toBe(1)
    expect(await shows($, /aaaa/)).toBe(true)
    host.sessionId = OTHER_CHAT
    await host.clock.advance(POLL_MS)
    expect(host.opened).toBe(2)
    expect(await shows($, /bbbb/)).toBe(true)
  })

  test('empties when the list is deleted or disappears between stat and read', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), 'gone soon')
    await start($)
    await host.clock.advance(POLL_MS)
    host.remove(fileOf(CHAT))
    await host.clock.advance(POLL_MS)
    expect(await shows($, EMPTY)).toBe(true)

    host.save(fileOf(CHAT), 'racing')
    await host.clock.advance(POLL_MS)
    expect(await shows($, /racing/)).toBe(true)
    host.save(fileOf(CHAT), 'vanished')
    host.onRead = () => ({ deny: '$.fs.read failed: ENOENT' })
    await host.clock.advance(POLL_MS)
    expect(await shows($, EMPTY)).toBe(true)
  })

  test('keeps the current chat on transient errors but clears after switching chats', async ($, on) => {
    const host = hostOf(on)
    host.save(fileOf(CHAT), 'stable')
    await start($)
    await host.clock.advance(POLL_MS)
    expect(await shows($, /stable/)).toBe(true)

    host.onStat = () => ({ deny: '$.fs.stat failed: EACCES' })
    await host.clock.advance(POLL_MS)
    expect(await shows($, /stable/)).toBe(true)

    host.onStat = null
    host.save(fileOf(CHAT), 'updated')
    host.onRead = () => ({ deny: '$.fs.read failed: EACCES' })
    await host.clock.advance(POLL_MS)
    expect(await shows($, /stable/)).toBe(true)

    host.sessionId = OTHER_CHAT
    host.onRead = null
    host.onStat = () => ({ deny: '$.fs.stat failed: EACCES' })
    await host.clock.advance(POLL_MS)
    expect(await shows($, EMPTY)).toBe(true)

    host.onStat = null
    host.save(fileOf(OTHER_CHAT), 'other')
    host.onRead = () => ({ deny: '$.fs.read failed: EACCES' })
    await host.clock.advance(POLL_MS)
    expect(await shows($, EMPTY)).toBe(true)
  })

  test('treats non-files and empty session ids as empty without reading', async ($, on) => {
    const host = hostOf(on)
    host.saveKind(fileOf(CHAT), 'dir')
    host.save(fileOf(''), 'wrong')
    await start($)
    await host.clock.advance(POLL_MS)
    expect(host.reads).toBe(0)
    expect(await shows($, EMPTY)).toBe(true)

    const statsBeforeEmpty = host.stats
    host.sessionId = ''
    await host.clock.advance(POLL_MS)
    expect(host.stats).toBe(statsBeforeEmpty)
    expect(host.reads).toBe(0)
    expect(await shows($, EMPTY)).toBe(true)
  })

  test('keeps polling after an auto-open ui.open rejection', async ($, on) => {
    const host = hostOf(on)
    host.openReply = { deny: 'pane owned by another plugin' }
    host.save(fileOf(CHAT), 'first')
    await start($)
    await host.clock.advance(0)
    expect(await shows($, /first/)).toBe(true)

    host.openReply = { isPlaced: true }
    host.save(fileOf(CHAT), 'second')
    await host.clock.advance(POLL_MS)
    expect(await shows($, /second/)).toBe(true)
  })

  test('treats unset CLAUDE_CONFIG_DIR and HOME as absent instead of reading a relative path', async ($, on) => {
    const host = hostOf(on, {})
    host.save(`undefined/.claude/pending/${CHAT}.md`, 'wrong')
    await start($)
    await host.clock.advance(POLL_MS)
    expect(host.stats).toBe(0)
    expect(host.reads).toBe(0)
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

  test('cancels the previous interval when session.start runs again', async ($, on) => {
    const host = hostOf(on)
    await start($)
    await start($)
    await host.clock.advance(0)
    const before = host.stats
    await host.clock.advance(POLL_MS)
    expect(host.stats - before).toBe(1)
  })

  test('coalesces overlapping polls and prevents a slow poll from overwriting a newer /pending sync', async ($, on) => {
    const host = hostOf(on)
    await start($)
    await host.clock.advance(0)

    let releaseFirstRead!: () => void
    const firstRead = new Promise<void>(resolve => {
      releaseFirstRead = resolve
    })
    let blocked = false
    host.save(fileOf(CHAT), 'v1')
    host.onRead = async () => {
      if (blocked) return null
      blocked = true
      await firstRead
      return { value: 'v1' }
    }

    await host.clock.advance(POLL_MS)
    const statsAtFirstTick = host.stats
    await host.clock.advance(POLL_MS)
    await host.clock.advance(POLL_MS)
    await host.clock.advance(POLL_MS)
    expect(host.stats).toBe(statsAtFirstTick)

    host.save(fileOf(CHAT), 'v2')
    const commandPromise = $.command.run({ command: 'pending', args: '' })
    releaseFirstRead()
    const answer = await commandPromise

    expect(answer.text).toBe('Pending panel opened.')
    expect(await shows($, /v2/)).toBe(true)
    expect(host.stats - statsAtFirstTick).toBe(2)
  })
})

describe('/pending', () => {
  test('reopens the panel once on the latest list without calling the model', async ($, on) => {
    const host = hostOf(on)
    await start($)
    await host.clock.advance(0)
    host.save(fileOf(CHAT), 'fresh')
    const answer = await $.command.run({ command: 'pending', args: '' })
    expect(answer.text).toBe('Pending panel opened.')
    expect(answer.isTextDisplayOnly).toBe(true)
    expect(answer.context ?? []).toEqual([])
    expect(host.opened).toBe(1)
    expect(await shows($, /fresh/)).toBe(true)

    host.save(fileOf(CHAT), 'updated after manual open')
    await host.clock.advance(POLL_MS)
    expect(await shows($, /updated after manual open/)).toBe(true)
    expect(host.opened).toBe(1)
  })

  test('says so when nothing is tracked or the file is whitespace', async ($, on) => {
    const host = hostOf(on)
    await start($)
    const empty = await $.command.run({ command: 'pending', args: '' })
    expect(empty.text).toMatch(EMPTY)
    expect(empty.isTextDisplayOnly).toBe(true)
    expect(host.opened).toBe(1)

    host.save(fileOf(CHAT), '  \n ')
    const blank = await $.command.run({ command: 'pending', args: '' })
    expect(blank.text).toMatch(EMPTY)
    expect(blank.isTextDisplayOnly).toBe(true)
  })

  test('reports the host reason when the pane cannot be placed', async ($, on) => {
    const host = hostOf(on)
    host.openReply = { isPlaced: false, reason: 'no-surface: no surface attached' }
    host.save(fileOf(CHAT), 'ready')
    await start($)
    const answer = await $.command.run({ command: 'pending', args: '' })
    expect(answer.text).toBe('no-surface: no surface attached')
    expect(answer.isTextDisplayOnly).toBe(true)
  })

  test('returns a display-only error when ui.open rejects', async ($, on) => {
    const host = hostOf(on)
    host.openReply = { deny: 'pane owned by another plugin' }
    await start($)
    const answer = await $.command.run({ command: 'pending', args: '' })
    expect(answer.text).toMatch(/^pending: .*pane owned by another plugin/)
    expect(answer.isTextDisplayOnly).toBe(true)
    expect(answer.exitCode).toBe(1)
  })
})
