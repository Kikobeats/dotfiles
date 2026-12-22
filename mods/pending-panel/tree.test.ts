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
