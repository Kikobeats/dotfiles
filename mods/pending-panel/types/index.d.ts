export type Pending = {
  sessionId: string
  mtimeMs: number | null
  size: number
  text: string
  openedSessions: readonly string[]
}

declare module 'claude-code' {
  interface PluginState {
    'pending-panel': { list: Shaped<Pending>; tree: Shaped<string> }
  }
}
