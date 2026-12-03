import { execFileSync } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'

import { createArgs, forkCommand, projectDir, promptOf, resolveSession } from './lib.mjs'

const fail = message => {
  console.log(`fork-tab: ${message.replace(/\s+/g, ' ').trim()}`)
  process.exit(1)
}

const listTranscripts = dir => () => {
  try {
    return readdirSync(dir).map(name => ({ name, modifiedMs: statSync(join(dir, name)).mtimeMs }))
  } catch {
    return []
  }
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

const cwd = process.cwd()
const sessionId = resolveSession({
  given: process.argv[2],
  transcripts: listTranscripts(projectDir(cwd, homedir()))
})
if (!sessionId) fail(`no Claude Code session found for ${cwd}`)

const command = forkCommand({ sessionId, prompt: promptOf(process.argv), shell: userInfo().shell })
const reply = orcaReply(createArgs({ command, cwd }))
if (!reply?.ok) fail(`orca terminal create failed: ${reply?.error?.message ?? 'unexpected reply'}`)

console.log(`Forked session ${sessionId} into a new Orca tab, in ${cwd}.`)
