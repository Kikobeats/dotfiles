import { readFileSync, rmSync } from 'node:fs'
import { parseArgs } from 'node:util'

import { oneTarget } from './lib.mjs'

const USAGE = 'usage: start.mjs [--target-file <path>]'

const firstLine = error => String(error?.message ?? error).split('\n')[0]

const readAndRemove = path => {
  try {
    return oneTarget(readFileSync(path, 'utf8').split(/\s+/))
  } catch (error) {
    return { ok: false, message: `cannot read the target file: ${firstLine(error)}` }
  } finally {
    try {
      rmSync(path, { force: true })
    } catch {}
  }
}

const targetFilePath = argv => {
  try {
    const path = parseArgs({ args: argv.slice(2), options: { 'target-file': { type: 'string' } } }).values['target-file']
    return { ok: true, path }
  } catch (error) {
    return { ok: false, message: `${USAGE}: ${firstLine(error)}` }
  }
}

export const targetFileOf = argv => {
  const parsed = targetFilePath(argv)
  if (!parsed.ok) return parsed
  if (parsed.path === undefined) return { ok: true, target: null }
  return parsed.path ? readAndRemove(parsed.path) : { ok: false, message: `${USAGE}: the path is empty` }
}
