import type { TabRow } from '../types'

export type Tab = { handle: string; title: string; worktreePath: string; connected: boolean }

export const reviewUrlsIn = (records: readonly string[]): Map<string, string> =>
  new Map(
    records.flatMap(record => {
      try {
        const { handle, url } = JSON.parse(record)
        return typeof handle === 'string' && typeof url === 'string' && url.startsWith('https://') ? [[handle, url] as const] : []
      } catch {
        return []
      }
    })
  )

export const tabsIn = (stdout: string): Tab[] => {
  try {
    const terminals = JSON.parse(stdout)?.result?.terminals
    return Array.isArray(terminals) ? terminals.filter((tab: Tab) => tab?.connected && typeof tab.handle === 'string') : []
  } catch {
    return []
  }
}

const PULL_REQUEST = /\/([^/]+?)\/(?:-\/merge_requests|pull)\/(\d+)/

export const linkedTitle = (title: string, url: string): { name: string; ref: string } => {
  const [, repo, number] = url.match(PULL_REQUEST) ?? []
  if (!repo) return { name: title, ref: '' }
  const ref = `${repo.toLowerCase()}#${number}`
  return { name: title.replace(new RegExp(`\\s*${ref.replace(/\./g, '\\.')}(?!\\d)`, 'i'), '').trim(), ref }
}

const reviewedBy = (title: string, urls: ReadonlyMap<string, string>): string => {
  if (!title.startsWith('rev:')) return ''
  return [...urls.values()].find(url => linkedTitle(title, url).name !== title) ?? ''
}

export const treeOf = (
  tabs: readonly Tab[],
  parents: ReadonlyMap<string, string>,
  self: string,
  urls: ReadonlyMap<string, string> = new Map()
): TabRow[] => {
  const byHandle = new Map(tabs.map(tab => [tab.handle, tab]))
  const own = byHandle.get(self)
  if (!own) return []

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
  const rows: TabRow[] = []
  const draw = (handle: string, lead: string, indent: string): void => {
    const tab = byHandle.get(handle)
    if (!tab || drawn.has(handle)) return
    drawn.add(handle)
    const elsewhere = tab.worktreePath === own.worktreePath ? '' : ` (${tab.worktreePath.split('/').pop()})`
    rows.push({ handle, lead, title: `${tab.title}${elsewhere}`, isSelf: handle === self, url: urls.get(handle) ?? reviewedBy(tab.title, urls) })
    const children = tabs.filter(child => parentOf(child.handle) === handle && !drawn.has(child.handle))
    children.forEach((child, index) => {
      const isLast = index === children.length - 1
      draw(child.handle, `${indent}${isLast ? '└─ ' : '├─ '}`, `${indent}${isLast ? '   ' : '│  '}`)
    })
  }

  draw(rootOf(self), '', '')
  for (const tab of tabs) if (tab.worktreePath === own.worktreePath) draw(rootOf(tab.handle), '', '')

  return rows.length > 1 ? rows : []
}
