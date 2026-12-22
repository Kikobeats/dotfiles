import { execFileSync } from 'node:child_process'
import { userInfo } from 'node:os'

import { recordParent } from '../parent.mjs'
import { createArgs, forkCommand, isSessionId, optionsOf } from './lib.mjs'

const fail = message => {
  console.log(`fork-tab: ${message.replace(/\s+/g, ' ').trim()}`)
  process.exit(1)
}

const parseJson = text => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const orcaReply = args => {
  try {
    return parseJson(execFileSync('orca', args, { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }))
  } catch (error) {
    return parseJson(error.stdout) ?? { ok: false, error: { message: String(error.stderr || error.message).split('\n')[0] } }
  }
}

let options
try {
  options = optionsOf(process.argv.slice(2))
} catch (error) {
  fail(error.message)
}

if (!isSessionId(options.session)) fail('this session has no id to fork; run claude --resume <id> --fork-session by hand')

const cwd = process.cwd()
const command = forkCommand({ sessionId: options.session, prompt: options.prompt, shell: userInfo().shell })
const reply = orcaReply(createArgs({ command, cwd }))
if (!reply?.ok) fail(`orca terminal create failed: ${reply?.error?.message ?? 'unexpected reply'}`)

recordParent(reply.result?.terminal?.handle)
console.log(`Forked session ${options.session} into a new Orca tab, in ${cwd}.`)
