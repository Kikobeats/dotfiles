import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const RULE = readFileSync(join(import.meta.dirname, 'rules', 'orca.md'), 'utf8')

export const ROOT_FLAG = RULE.match(/^ *(--parent-worktree .+)$/m)[1]
