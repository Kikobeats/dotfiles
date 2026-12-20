export type Pending = { sessionId: string; mtimeMs: number; text: string }

declare module 'claude-code' {
  interface PluginState {
    'pending-panel': { list: Shaped<Pending> }
  }
}
