import { basename } from 'node:path'
import { parseArgs } from 'node:util'

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isSessionId = value => SESSION_ID.test(value ?? '')

export const optionsOf = args => {
  const { values } = parseArgs({
    args,
    options: { session: { type: 'string' }, 'prompt-file': { type: 'string' } },
    strict: true
  })
  return { session: values.session ?? '', promptFile: values['prompt-file'] ?? null }
}

const posixQuote = text => `'${text.replace(/'/g, `'"'"'`)}'`

const fishQuote = text => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

export const quoteFor = shell => (basename(shell ?? '') === 'fish' ? fishQuote : posixQuote)

export const forkCommand = ({ sessionId, prompt, shell }) => {
  const command = `claude --resume ${sessionId} --fork-session`
  return prompt ? `${command} ${quoteFor(shell)(prompt)}` : command
}

export const TAB_TITLE = 'fork'

export const createArgs = ({ command, cwd }) => [
  'terminal', 'create',
  '--worktree', `path:${cwd}`,
  '--title', TAB_TITLE,
  '--command', command,
  '--focus',
  '--json'
]
