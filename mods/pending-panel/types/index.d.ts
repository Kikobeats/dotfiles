export type Pending = {
  sessionId: string
  mtimeMs: number | null
  size: number
  text: string
  openedSessions: readonly string[]
}

export type TabRow = { handle: string; lead: string; title: string; isSelf: boolean; url: string }

export type Plan = { sessionId: string; text: string }

export type View = 'goal' | 'plan'

declare module 'claude-code' {
  interface PluginState {
    'pending-panel': { list: Shaped<Pending>; tree: Shaped<readonly TabRow[]>; plan: Shaped<Plan>; view: View }
  }
}
