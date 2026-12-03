import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { userInfo } from 'node:os'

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

const readPrompt = path => {
  try {
    return { prompt: readFileSync(path, 'utf8').trim() }
  } catch (error) {
    return { error }
  }
}

const takePrompt = path => {
  if (!path) return ''
  const { prompt, error } = readPrompt(path)
  rmSync(path, { force: true })
  if (error) fail(`cannot read the prompt file: ${error.message}`)
  return prompt
}

let options
try {
  options = optionsOf(process.argv.slice(2))
} catch (error) {
  fail(error.message)
}

const prompt = takePrompt(options.promptFile)
if (!isSessionId(options.session)) fail('this session has no id to fork; run claude --resume <id> --fork-session by hand')

const cwd = process.cwd()
const command = forkCommand({ sessionId: options.session, prompt, shell: userInfo().shell })
const reply = orcaReply(createArgs({ command, cwd }))
if (!reply?.ok) fail(`orca terminal create failed: ${reply?.error?.message ?? 'unexpected reply'}`)

console.log(`Forked session ${options.session} into a new Orca tab, in ${cwd}.`)
