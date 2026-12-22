import { describe, expect, mock, test } from 'claude-code/testing'

import { linkedTitle, reviewUrlsIn, tabsIn, treeOf } from './hooks/tree'

const textOf = (rows: ReturnType<typeof treeOf>) => rows.map(row => `${row.lead}${row.title}${row.isSelf ? ' *' : ''}`).join('\n')

const tab = (handle: string, title: string, worktreePath = '/w/repo') => ({ handle, title, worktreePath, connected: true })
const links = (...pairs: [string, string][]) => new Map(pairs)

describe('the tab tree', () => {
  test('draws children under their parent and marks this chat, from any tab of the family', () => {
    const tabs = [tab('a', 'main'), tab('b', 'orch: api'), tab('c', 'rev: api#1'), tab('d', 'orch: www', '/w/www')]
    const parents = links(['b', 'a'], ['c', 'b'], ['d', 'a'])
    expect(textOf(treeOf(tabs, parents, 'b'))).toBe('main\n├─ orch: api *\n│  └─ rev: api#1\n└─ orch: www (www)')
  })

  test('keeps unlinked tabs of this workspace at the top level and leaves other workspaces out', () => {
    const tabs = [tab('a', 'main'), tab('b', 'shell'), tab('c', 'other project', '/w/else')]
    expect(textOf(treeOf(tabs, links(), 'a'))).toBe('main *\nshell')
  })

  test('a closed parent leaves its child at the top, and a loop of links ends', () => {
    expect(treeOf([tab('b', 'child'), tab('c', 'peer')], links(['b', 'gone']), 'b')).toHaveLength(2)
    expect(treeOf([tab('a', 'one'), tab('b', 'two')], links(['a', 'b'], ['b', 'a']), 'a')).toHaveLength(2)
  })

  test('says nothing for a lone tab, an unknown tab or a bad reply', () => {
    expect(treeOf([tab('a', 'main')], links(), 'a')).toEqual([])
    expect(treeOf([tab('a', 'main')], links(), 'z')).toEqual([])
    expect(tabsIn('not json')).toEqual([])
    expect(tabsIn(JSON.stringify({ result: { terminals: [tab('a', 'x'), { ...tab('b', 'y'), connected: false }] } }))).toEqual([tab('a', 'x')])
  })

  test('names a tab as orca does when it has no title, and by its pane when split', () => {
    const terminals = [{ ...tab('a', 'x'), title: null }, { ...tab('b', 'shared'), paneTitle: 'right pane' }, { handle: 7, connected: true }]
    expect(tabsIn(JSON.stringify({ result: { terminals } })).map(({ title }) => title)).toEqual(['(untitled)', 'right pane'])
    expect(tabsIn(JSON.stringify({ result: { terminals: {} } }))).toEqual([])
  })

  test('links a restored review tab only when one claim names its repository and number', () => {
    const rows = (title: string, ...urls: string[]) =>
      treeOf([tab('a', 'main'), tab('b', title)], links(), 'a', new Map(urls.map((url, index) => [`gone${index}`, url])))[1]?.url
    expect(rows('rev: api#1', 'https://github.com/o/pi/pull/1')).toBe('')
    expect(rows('rev: api#1', 'https://github.com/o/api/pull/1', 'https://github.com/p/api/pull/1')).toBe('')
    expect(rows('rev: api#1', 'https://github.com/o/api/pull/1', 'https://github.com/o/api/pull/1')).toBe('https://github.com/o/api/pull/1')
    expect(rows('rev: api#1 ', 'https://github.com/o/www/pull/9')).toBe('')
    expect(rows('rev: my.api#1', 'https://github.com/o/myxapi/pull/1')).toBe('')
    expect(rows('rev: api#1', 'https://example.com/elsewhere')).toBe('')
    expect(rows('rev: Api#1', 'https://github.com/o/Api/pull/1')).toBe('https://github.com/o/Api/pull/1')
  })

  test('takes the pull request of a review tab from its claim, and only an https one', () => {
    const urls = reviewUrlsIn(['{"handle":"b","url":"https://github.com/o/r/pull/1"}', '{"handle":"c","url":"file:///x"}', '{"url":"https://x"}', 'nope', ''])
    expect([...urls]).toEqual([['b', 'https://github.com/o/r/pull/1']])
  })

  test('names the link after the pull request and keeps the rest of the title for the tab', () => {
    const url = 'https://github.com/o/www/pull/26'
    expect(linkedTitle('rev: www#26 (www)', url)).toEqual({ name: 'rev: (www)', ref: 'www#26' })
    expect(linkedTitle('rev: www#260', url)).toEqual({ name: 'rev: www#260', ref: 'www#26' })
    expect(linkedTitle('Reviewing', url)).toEqual({ name: 'Reviewing', ref: 'www#26' })
    expect(linkedTitle('rev: api#7', 'https://gitlab.com/microlink/api/-/merge_requests/7')).toEqual({ name: 'rev:', ref: 'api#7' })
    expect(linkedTitle('main', '')).toEqual({ name: 'main', ref: '' })
  })

  test('links a restored review tab, whose claim holds its old handle, by the name in its title', () => {
    const urls = new Map([['gone', 'https://github.com/o/r/pull/1']])
    const rows = treeOf([tab('a', 'main'), tab('b', 'rev: r#1'), tab('c', 'rev: r#12'), tab('d', 'fix r#1')], links(), 'a', urls)
    expect(rows.map(row => row.url)).toEqual(['', 'https://github.com/o/r/pull/1', '', ''])
  })

  test('each tab of the panel links to its tab and to its pull request', async ($, on) => {
    mock.clock(on)
    const env: Record<string, string> = { CLAUDE_CONFIG_DIR: '/c', ORCA_TERMINAL_HANDLE: 'a', ORCA_TABS_STATE_DIR: '/s' }
    const ran: string[][] = []
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    on('session.id', () => ({ value: 's' }))
    on('session.info', () => ({ value: { transcriptPath: '' } }))
    on('env.get', (_, e) => ({ value: env[e.name] }))
    on('fs.stat', () => ({ deny: 'ENOENT' }))
    on('fs.list', () => ({ value: [{ name: 'x.json', kind: 'file', size: 1, mtimeMs: 1, isLink: false }] }))
    on('fs.read', (_, e) => {
      if (e.path === '/c/tabs/b') return { value: 'a\n' }
      if (e.path === '/s/reviews/x.json') return { value: '{"handle":"b","url":"https://github.com/o/r/pull/1"}' }
      return { deny: 'ENOENT' }
    })
    on('process.run', (_, e) => {
      ran.push([...e.argv])
      return { value: { exitCode: 0, stdout: JSON.stringify({ result: { terminals: [tab('a', 'main'), tab('b', 'rev: r#1')] } }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    })
    on('ui.open', () => ({ value: { isPlaced: true } }))
    await $.command.run({ command: 'mission-control', args: '' })
    const ui = await $.ui.mount({
      plugin: 'pending-panel', component: 'Pane', requestId: 'pending', surface: 'terminal',
      props: { title: 'Mission control', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} }
    })
    expect((await ui.find({ type: 'Link' }))?.props).toMatchObject({ href: 'https://github.com/o/r/pull/1', label: 'r#1' })
    expect(await ui.find({ type: 'Button', text: /r#1/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /└─/ })).toBeDefined()
    await ui.press({ key: 'b' })
    expect(ran.at(-1)).toEqual(['orca', 'terminal', 'switch', '--terminal', 'b'])
    await ui.unmount()
  })
})

const PANE_PROPS = {
  plugin: 'pending-panel', component: 'Pane', requestId: 'pending', surface: 'terminal',
  props: { title: 'Mission control', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} }
} as const

describe('the tree in the panel', () => {
  const orca = (on: Parameters<Parameters<typeof test>[1]>[1], titles: () => string[], switching: () => object) => {
    const clock = mock.clock(on)
    const lists: string[][] = []
    const status: unknown[] = []
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    on('session.id', () => ({ value: 's' }))
    on('session.info', () => ({ value: { transcriptPath: '' } }))
    on('env.get', (_, e) => ({ value: ({ CLAUDE_CONFIG_DIR: '/c', ORCA_TERMINAL_HANDLE: 'a', HOME: '/h' } as Record<string, string>)[e.name] }))
    on('fs.stat', () => ({ deny: 'ENOENT' }))
    on('fs.list', () => ({ deny: 'ENOENT' }))
    on('fs.read', () => ({ deny: 'ENOENT' }))
    on('ui.status', (_, e) => {
      status.push(e)
      return { value: undefined }
    })
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('process.run', (_, e) => {
      if (e.argv[2] === 'switch') return switching() as never
      lists.push([...e.argv])
      const terminals = titles().map((title, index) => tab('abcd'[index]!, title))
      return { value: { exitCode: 0, stdout: JSON.stringify({ result: { terminals } }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    })
    return { clock, lists, status }
  }

  test('asks orca for every tab, not only the first page', async ($, on) => {
    const host = orca(on, () => ['main', 'shell'], () => ({ deny: 'no' }))
    await $.command.run({ command: 'mission-control', args: '' })
    expect(host.lists[0]).toEqual(['orca', 'terminal', 'list', '--limit', '10000', '--json'])
  })

  test('says when a tab cannot be opened, and keeps a button for a tab named only by its pull request', async ($, on) => {
    const host = orca(on, () => ['main', ''], () => ({ deny: 'orca is gone' }))
    await $.command.run({ command: 'mission-control', args: '' })
    const ui = await $.ui.mount(PANE_PROPS)
    expect((await ui.find({ type: 'Button' }))?.props).toMatchObject({ label: 'tab' })
    await ui.press({ key: 'b' })
    expect(host.status).toHaveLength(1)
    await ui.unmount()
  })
})

describe('the plan view', () => {
  const PANE = {
    plugin: 'pending-panel', component: 'Pane', requestId: 'pending', surface: 'terminal',
    props: { title: 'Mission control', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} }
  } as const

  const host = (on: Parameters<Parameters<typeof test>[1]>[1], files: Map<string, string>) => {
    mock.clock(on)
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    on('session.id', () => ({ value: 's' }))
    on('session.info', () => ({ value: { transcriptPath: '' } }))
    on('env.get', (_, e) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' ? '/c' : undefined }))
    on('fs.stat', () => ({ deny: 'ENOENT' }))
    on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
    on('fs.read', (_, e) => (files.has(e.path) ? { value: files.get(e.path) ?? '' } : { deny: 'ENOENT' }))
    on('fs.write', (_, e) => {
      files.set(e.path, e.text)
      return { value: undefined }
    })
    on('ui.open', () => ({ value: { isPlaced: true } }))
  }

  test('switches between the goal and a drafted plan', async ($, on) => {
    host(on, new Map([['/c/plans/s-drafts/plan-for-review.md', '# Ship it']]))
    await $.command.run({ command: 'mission-control', args: '' })
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: 'Markdown', text: /Ship it/ })).toBeUndefined()
    await ui.press({ key: 'plan' })
    expect((await ui.find({ type: 'Markdown', text: /Ship it/ }))?.props).toMatchObject({ text: '**Ship it**' })
    await ui.press({ key: 'goal' })
    expect(await ui.find({ type: 'Markdown', text: /Ship it/ })).toBeUndefined()
    await ui.unmount()
  })

  test('keeps the plan approved in plan mode, over an older draft', async ($, on) => {
    const files = new Map([['/c/plans/s-drafts/plan-for-review.md', '# Draft']])
    host(on, files)
    on('tool.call', () => ({ result: { plan: '# Approved', isAgent: false } }))
    await $.command.run({ command: 'mission-control', args: '' })
    await $.tool.call({ tool: 'ExitPlanMode' })
    expect(files.get('/c/pending/s.plan.md')).toBe('# Approved')
    const ui = await $.ui.mount(PANE)
    await ui.press({ key: 'plan' })
    expect(await ui.find({ type: 'Markdown', text: /Approved/ })).toBeDefined()
    await ui.unmount()
  })

  test('shows no switcher without a plan', async ($, on) => {
    host(on, new Map())
    await $.command.run({ command: 'mission-control', args: '' })
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: 'Button' })).toBeUndefined()
    await ui.unmount()
  })
})

describe('the plan the chat followed', () => {
  const host = (on: Parameters<Parameters<typeof test>[1]>[1], ran: object) => {
    const written: string[] = []
    mock.clock(on)
    on('session.id', () => ({ value: 's' }))
    on('env.get', (_, e) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' ? '/c' : undefined }))
    on('fs.write', (_, e) => {
      written.push(e.path)
      return { value: undefined }
    })
    on('tool.call', () => ran as never)
    return written
  }

  test('is not replaced by the plan of a subagent', async ($, on) => {
    const written = host(on, { result: { plan: '# Sub', isAgent: true } })
    await $.tool.call({ tool: 'ExitPlanMode' })
    expect(written).toEqual([])
  })

  test('is not kept when the plan is rejected or the call fails', async ($, on) => {
    let ran: object = { deny: 'keep planning' }
    const written: string[] = []
    mock.clock(on)
    on('fs.write', (_, e) => {
      written.push(e.path)
      return { value: undefined }
    })
    on('env.get', () => ({ value: '/c' }))
    on('session.id', () => ({ value: 's' }))
    on('tool.call', () => ran as never)
    await $.tool.call({ tool: 'ExitPlanMode' })
    ran = { isError: true, result: { plan: '# No', isAgent: false }, text: 'failed' }
    await $.tool.call({ tool: 'ExitPlanMode' })
    expect(written).toEqual([])
  })

  test('shows headings upright and leaves fenced code and bold alone', async ($, on) => {
    const draft = ['# Fix **all**', '', '```inline``` text', '', '# After inline', '', '```sh', '```js', '# a comment', '```', '', '~~~', '# other', '~~~', '', '# Last', '', '```', '# open'].join('\r\n')
    mock.clock(on)
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    on('session.id', () => ({ value: 's' }))
    on('session.info', () => ({ value: { transcriptPath: '' } }))
    on('env.get', (_, e) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' ? '/c' : undefined }))
    on('fs.stat', () => ({ deny: 'ENOENT' }))
    on('fs.exists', (_, e) => ({ value: e.path.endsWith('plan-for-review.md') }))
    on('fs.read', () => ({ value: draft }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    await $.command.run({ command: 'mission-control', args: '' })
    const ui = await $.ui.mount(PANE_PROPS)
    await ui.press({ key: 'plan' })
    expect((await ui.find({ type: 'Markdown' }))?.props).toMatchObject({
      text: draft.replace('# Fix **all**', '**Fix all**').replace('# After inline', '**After inline**').replace('# Last', '**Last**')
    })
    await ui.unmount()
  })
})

type On = Parameters<Parameters<typeof test>[1]>[1]

const listing = (terminals: object[], exitCode = 0) => ({
  value: { exitCode, stdout: exitCode ? '' : JSON.stringify({ result: { terminals } }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
})

const liveHost = (on: On) => {
  const host = {
    clock: mock.clock(on),
    env: { CLAUDE_CONFIG_DIR: '/c', ORCA_TERMINAL_HANDLE: 'a', ORCA_TABS_STATE_DIR: '/s' } as Record<string, string>,
    sessionId: 's',
    files: new Map<string, string>(),
    entries: [] as { name: string; kind: 'file' | 'dir'; size: number; mtimeMs: number; isLink: boolean }[],
    reads: [] as string[],
    probes: [] as string[],
    listed: [] as string[],
    lists: 0,
    treeWrites: 0,
    status: 0,
    list: (async () => listing([tab('a', 'main'), tab('b', 'shell')])) as (call: number) => Promise<ReturnType<typeof listing>>,
    exists: null as ((path: string) => Promise<boolean> | null) | null
  }
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: host.sessionId }))
  on('session.info', () => ({ value: { transcriptPath: '' } }))
  on('env.get', (_, e) => ({ value: host.env[e.name] }))
  on('fs.stat', () => ({ deny: 'ENOENT' }))
  on('fs.list', (_, e) => {
    host.listed.push(e.path)
    return { value: host.entries }
  })
  on('fs.exists', async (_, e) => {
    host.probes.push(e.path)
    return { value: (await host.exists?.(e.path)) ?? host.files.has(e.path) }
  })
  on('fs.read', (_, e) => {
    host.reads.push(e.path)
    return host.files.has(e.path) ? { value: host.files.get(e.path) ?? '' } : { deny: 'ENOENT' }
  })
  on('fs.write', (_, e) => {
    host.files.set(e.path, e.text)
    return { value: undefined }
  })
  on('state.set', (_, e, next) => {
    if (JSON.stringify(e).includes('"tree"')) host.treeWrites++
    return next(e)
  })
  on('ui.status', () => {
    host.status++
    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', async () => host.list(host.lists++))
  return host
}

type Live = Parameters<Parameters<typeof test>[1]>[0]

const begin = ($: Live) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
const open = ($: Live) => $.command.run({ command: 'mission-control', args: '' })
const look = async ($: Live) => $.ui.mount(PANE_PROPS)
const drawn = async ($: Live, text: RegExp) => {
  const ui = await look($)
  const found = (await ui.find({ type: 'Text', text })) ?? (await ui.find({ type: 'Button', text })) ?? (await ui.find({ type: 'Markdown', text }))
  await ui.unmount()
  return found !== undefined
}
const DRAFT = '/c/plans/s-drafts/plan-for-review.md'
const settle = async () => {
  for (let turn = 0; turn < 200; turn++) await null
}

describe('keeping the panel current', () => {
  test('lists the tabs at start and every ten seconds, with one timer after a second start', async ($, on) => {
    const host = liveHost(on)
    await begin($)
    await begin($)
    await host.clock.advance(0)
    const atStart = host.lists
    expect(atStart).toBeGreaterThan(0)
    await host.clock.advance(10_000)
    expect(host.lists).toBe(atStart + 1)
  })

  test('keeps the tree when orca fails, and writes it only when it changes', async ($, on) => {
    const host = liveHost(on)
    host.list = async call => listing([tab('a', 'main'), tab('b', 'shell')], call === 2 ? 1 : 0)
    await open($)
    await open($)
    expect(host.treeWrites).toBe(1)
    await open($)
    expect(await drawn($, /shell/)).toBe(true)
  })

  test('does not ask orca outside an Orca tab', async ($, on) => {
    const host = liveHost(on)
    delete host.env.ORCA_TERMINAL_HANDLE
    await open($)
    expect(host.lists).toBe(0)
  })

  test('reads only the claim files of the review folder', async ($, on) => {
    const host = liveHost(on)
    const entry = (name: string, kind: 'file' | 'dir') => ({ name, kind, size: 1, mtimeMs: 1, isLink: false })
    host.entries = [entry('one.json', 'file'), entry('old.json', 'dir'), entry('lock', 'file')]
    await open($)
    expect(host.reads.filter(path => path.startsWith('/s/'))).toEqual(['/s/reviews/one.json'])
  })

  test('looks for claims under the home, and nowhere without one', async ($, on) => {
    const host = liveHost(on)
    delete host.env.ORCA_TABS_STATE_DIR
    await open($)
    host.env.HOME = '/h'
    await open($)
    expect(host.listed).toEqual(['/h/.cache/orca-tabs/reviews'])
  })

  test('a slow tab listing never replaces a newer one', async ($, on) => {
    const host = liveHost(on)
    let release = () => {}
    const gate = new Promise<void>(resolve => (release = resolve))
    host.list = async call => {
      if (call === 0) await gate
      return listing([tab('a', 'main'), tab('b', call === 0 ? 'old' : 'new')])
    }
    await begin($)
    await settle()
    const asked = open($)
    await settle()
    release()
    await asked
    expect(await drawn($, /new/)).toBe(true)
    expect(await drawn($, /old/)).toBe(false)
  })

  test('a slow tab listing from the timer never replaces the one the command asked for', async ($, on) => {
    const host = liveHost(on)
    let release = () => {}
    const gate = new Promise<void>(resolve => (release = resolve))
    host.list = async call => {
      if (call === 1) await gate
      return listing([tab('a', 'main'), tab('b', `list ${call}`)])
    }
    await begin($)
    await host.clock.advance(0)
    await host.clock.advance(10_000)
    const asked = open($)
    await settle()
    release()
    await asked
    expect(await drawn($, /list 2/)).toBe(true)
  })

  test('an approved plan is not replaced by a slower read of the draft', async ($, on) => {
    const host = liveHost(on)
    host.files.set(DRAFT, '# Draft')
    on('tool.call', () => ({ result: { plan: '# Approved', isAgent: false } }))
    let release = () => {}
    const gate = new Promise<void>(resolve => (release = resolve))
    let held = () => {}
    const reading = new Promise<void>(resolve => (held = resolve))
    let isHeld = true
    host.exists = path => {
      if (!isHeld || !path.endsWith('.plan.md')) return null
      isHeld = false
      held()
      return gate.then(() => false)
    }
    const slow = open($)
    await reading
    const approved = $.tool.call({ tool: 'ExitPlanMode' })
    await settle()
    release()
    await Promise.all([slow, approved])
    const ui = await look($)
    await ui.press({ key: 'plan' })
    expect((await ui.find({ type: 'Markdown' }))?.props).toMatchObject({ text: '**Approved**' })
    await ui.unmount()
  })

  test('looks for no plan without a config folder', async ($, on) => {
    const host = liveHost(on)
    delete host.env.CLAUDE_CONFIG_DIR
    await open($)
    expect(host.probes).toEqual([])
  })

  test('keeps the plan of the new chat even when its text is the same', async ($, on) => {
    const host = liveHost(on)
    host.files.set(DRAFT, '# Same')
    host.files.set('/c/plans/t-drafts/plan-for-review.md', '# Same')
    await open($)
    host.sessionId = 't'
    await open($)
    expect(await drawn($, /Plan/)).toBe(true)
  })

  test('hides the plan of the chat before this one', async ($, on) => {
    const host = liveHost(on)
    host.files.set(DRAFT, '# Old')
    await open($)
    host.sessionId = 't'
    expect(await drawn($, /Plan/)).toBe(false)
  })

  test('goes back to the goal when the plan is gone', async ($, on) => {
    const host = liveHost(on)
    host.files.set(DRAFT, '# Gone soon')
    await open($)
    const ui = await look($)
    await ui.press({ key: 'plan' })
    await ui.unmount()
    host.files.delete(DRAFT)
    await open($)
    expect(await drawn($, /shell/)).toBe(true)
  })

  test('says nothing when a plan is rejected', async ($, on) => {
    const host = liveHost(on)
    on('tool.call', () => ({ deny: 'keep planning' }) as never)
    await $.tool.call({ tool: 'ExitPlanMode' })
    expect(host.status).toBe(0)
  })

  test('writes nothing for an approval that carries no plan', async ($, on) => {
    const host = liveHost(on)
    on('tool.call', () => ({ result: { plan: null, isAgent: false } }))
    await $.tool.call({ tool: 'ExitPlanMode' })
    expect([...host.files.keys()]).toEqual([])
    expect(host.status).toBe(0)
  })

  test('marks this chat once, with its name bold and a gap before a pull request', async ($, on) => {
    const host = liveHost(on)
    host.list = async () => listing([tab('a', 'main'), tab('b', 'rev: r#1')])
    host.entries = [{ name: 'x.json', kind: 'file', size: 1, mtimeMs: 1, isLink: false }]
    host.files.set('/s/reviews/x.json', '{"handle":"b","url":"https://github.com/o/r/pull/1"}')
    await open($)
    const ui = await look($)
    expect(await ui.findAll({ type: 'Text', text: /this chat/ })).toHaveLength(1)
    expect((await ui.find({ type: 'Text', text: /^main$/ }))?.props).toMatchObject({ bold: true })
    expect(await ui.find({ type: 'Text', text: /^rev:$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^ $/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Tabs$/ })).toBeDefined()
    await ui.unmount()
  })

  test('draws no tab heading without tabs', async ($, on) => {
    const host = liveHost(on)
    host.list = async () => listing([tab('a', 'main')])
    host.files.set(DRAFT, '# Alone')
    await open($)
    expect(await drawn($, /^Tabs$/)).toBe(false)
  })
})
