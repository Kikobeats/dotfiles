import { basename, join } from 'node:path'

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TRANSCRIPT = /\.jsonl$/

export const isSessionId = value => SESSION_ID.test(value ?? '')

export const projectDir = (cwd, home) =>
  join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))

export const newestSession = transcripts =>
  transcripts
    .filter(({ name }) => TRANSCRIPT.test(name) && isSessionId(name.replace(TRANSCRIPT, '')))
    .sort((a, b) => b.modifiedMs - a.modifiedMs)[0]
    ?.name.replace(TRANSCRIPT, '') ?? null

export const resolveSession = ({ given, transcripts }) =>
  isSessionId(given) ? given : newestSession(transcripts())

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

export const promptOf = argv => argv.slice(3).join(' ').trim()
