import { describe, expect, mock, test } from 'claude-code/testing'

import { tabsIn, treeOf } from './hooks/tree'

const tab = (handle: string, title: string, worktreePath = '/w/repo') => ({ handle, title, worktreePath, connected: true })
const links = (...pairs: [string, string][]) => new Map(pairs)

describe('the tab tree', () => {
  test('draws children under their parent and marks this chat, from any tab of the family', () => {
    const tabs = [tab('a', 'main'), tab('b', 'orch: api'), tab('c', 'rev: api#1'), tab('d', 'orch: www', '/w/www')]
    const parents = links(['b', 'a'], ['c', 'b'], ['d', 'a'])
    expect(treeOf(tabs, parents, 'b')).toBe('main\n├─ orch: api ← this chat\n│  └─ rev: api#1\n└─ orch: www (www)')
  })

  test('keeps unlinked tabs of this workspace at the top level and leaves other workspaces out', () => {
    const tabs = [tab('a', 'main'), tab('b', 'shell'), tab('c', 'other project', '/w/else')]
    expect(treeOf(tabs, links(), 'a')).toBe('main ← this chat\nshell')
  })

  test('a closed parent leaves its child at the top, and a loop of links ends', () => {
    expect(treeOf([tab('b', 'child'), tab('c', 'peer')], links(['b', 'gone']), 'b')).toBe('child ← this chat\npeer')
    expect(treeOf([tab('a', 'one'), tab('b', 'two')], links(['a', 'b'], ['b', 'a']), 'a').split('\n').length).toBe(2)
  })

  test('says nothing for a lone tab, an unknown tab or a bad reply', () => {
    expect(treeOf([tab('a', 'main')], links(), 'a')).toBe('')
    expect(treeOf([tab('a', 'main')], links(), 'z')).toBe('')
    expect(tabsIn('not json')).toEqual([])
    expect(tabsIn(JSON.stringify({ result: { terminals: [tab('a', 'x'), { ...tab('b', 'y'), connected: false }] } }))).toEqual([tab('a', 'x')])
  })

  test('the panel shows the tree built from orca and the recorded links', async ($, on) => {
    mock.clock(on)
    const env: Record<string, string> = { CLAUDE_CONFIG_DIR: '/c', ORCA_TERMINAL_HANDLE: 'a' }
    on('command.register', (_, e) => ({ value: { command: e.name } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.id', () => ({ value: 's' }))
    on('session.info', () => ({ value: { transcriptPath: '' } }))
    on('env.get', (_, e) => ({ value: env[e.name] }))
    on('fs.stat', () => ({ deny: 'ENOENT' }))
    on('fs.read', (_, e) => (e.path === '/c/tabs/b' ? { value: 'a\n' } : { deny: 'ENOENT' }))
    on('process.run', () => ({
      value: { exitCode: 0, stdout: JSON.stringify({ result: { terminals: [tab('a', 'main'), tab('b', 'orch: api')] } }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
    }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    await $.command.run({ command: 'pending', args: '' })
    const ui = await $.ui.mount({
      plugin: 'pending-panel', component: 'Pane', requestId: 'pending', surface: 'terminal',
      props: { title: 'Pending', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} }
    })
    expect(await ui.find({ type: 'Markdown', text: /└─ orch: api/ })).toBeDefined()
    await ui.unmount()
  })
})
