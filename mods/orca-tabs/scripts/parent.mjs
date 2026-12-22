import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const recordParent = (child, env = process.env) => {
  const parent = env.ORCA_TERMINAL_HANDLE
  if (!child || !parent) return
  const dir = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'tabs')
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, child), parent)
  } catch (error) {
    console.error(`orca-tabs: could not record the parent of ${child}: ${error.message}`)
  }
}
