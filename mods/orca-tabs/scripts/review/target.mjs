import { parseArgs } from 'node:util'

import { oneTarget } from './lib.mjs'

const USAGE = 'usage: start.mjs [--target=<pr url or number>]'

const firstLine = error => String(error?.message ?? error).split('\n')[0]

export const targetOf = argv => {
  let target
  try {
    target = parseArgs({ args: argv.slice(2), options: { target: { type: 'string' } } }).values.target
  } catch (error) {
    return { ok: false, message: `${USAGE}: ${firstLine(error)}` }
  }
  return oneTarget((target ?? '').split(/\s+/))
}
