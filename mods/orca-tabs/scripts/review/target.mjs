import { parseArgs } from 'node:util'

import { oneTarget } from './lib.mjs'

const USAGE = 'usage: start.mjs [--target=<pr url or number>] [--background]'

const firstLine = error => String(error?.message ?? error).split('\n')[0]

export const opensInBackground = argv => argv.includes('--background')

export const targetOf = argv => {
  let target
  try {
    target = parseArgs({ args: argv.slice(2), options: { target: { type: 'string' }, background: { type: 'boolean' } } }).values.target
  } catch (error) {
    return { ok: false, message: `${USAGE}: ${firstLine(error)}` }
  }
  return oneTarget((target ?? '').split(/\s+/))
}
