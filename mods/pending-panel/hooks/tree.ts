export type Tab = { handle: string; title: string; worktreePath: string; connected: boolean }

const SELF_MARK = '← this chat'

export const tabsIn = (stdout: string): Tab[] => {
  try {
    const terminals = JSON.parse(stdout)?.result?.terminals
    return Array.isArray(terminals) ? terminals.filter((tab: Tab) => tab?.connected && typeof tab.handle === 'string') : []
  } catch {
    return []
  }
}

export const treeOf = (tabs: readonly Tab[], parents: ReadonlyMap<string, string>, self: string): string => {
  const byHandle = new Map(tabs.map(tab => [tab.handle, tab]))
  const own = byHandle.get(self)
  if (!own) return ''

  const parentOf = (handle: string): string | null => {
    const parent = parents.get(handle)
    return parent && byHandle.has(parent) ? parent : null
  }
  const rootOf = (handle: string): string => {
    const seen = new Set([handle])
    let current = handle
    for (let parent = parentOf(current); parent && !seen.has(parent); parent = parentOf(current)) {
      seen.add(parent)
      current = parent
    }
    return current
  }

  const drawn = new Set<string>()
  const lines: string[] = []
  const draw = (handle: string, lead: string, indent: string): void => {
    const tab = byHandle.get(handle)
    if (!tab || drawn.has(handle)) return
    drawn.add(handle)
    const elsewhere = tab.worktreePath === own.worktreePath ? '' : ` (${tab.worktreePath.split('/').pop()})`
    lines.push(`${lead}${tab.title}${elsewhere}${handle === self ? ` ${SELF_MARK}` : ''}`)
    const children = tabs.filter(child => parentOf(child.handle) === handle && !drawn.has(child.handle))
    children.forEach((child, index) => {
      const isLast = index === children.length - 1
      draw(child.handle, `${indent}${isLast ? '└─ ' : '├─ '}`, `${indent}${isLast ? '   ' : '│  '}`)
    })
  }

  draw(rootOf(self), '', '')
  for (const tab of tabs) if (tab.worktreePath === own.worktreePath) draw(rootOf(tab.handle), '', '')

  return lines.length > 1 ? lines.join('\n') : ''
}
