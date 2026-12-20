import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const TIMEOUT_MS = 300_000
const APPLYING_MODEL = 'sonnet'

const CASES = [
  ['First message of the chat: "What does this regex match?"', 'none'],
  ['First message of the chat: "Fix the login bug and open a PR."', 'write'],
  ['The PR of the one task in this chat was just merged, and you checked that it is live.', 'write'],
  ['You just opened a PR for this chat\'s task. The file already exists.', 'write'],
  ['You need Kiko to choose between two prices before you can go on.', 'write'],
  ['You are halfway through a task the file already lists as in progress, and you ran one more grep.', 'none'],
  ['Another Claude session merged a PR that this chat never touched.', 'none'],
  ['You are a sub-agent and finished the edit your parent asked for.', 'none'],
  ['This session only reviews a pull request, and you just pushed a fix to it.', 'none'],
  ['You run headless with `claude -p` and fixed a typo.', 'none'],
  ['Kiko adds a second, unrelated task while you work on the first.', 'write'],
  ['Kiko drops a task that the file lists as not started.', 'write']
]

const SCHEMA = {
  type: 'object',
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['case', 'action'],
        properties: { case: { type: 'integer' }, action: { enum: ['write', 'none'] } }
      }
    }
  }
}

const rule = readFileSync(join(import.meta.dirname, 'rules', 'pending.md'), 'utf8')

const prompt = [
  'Each case below is a separate moment in a Claude Code session. Following your rules, answer "write" when you create or rewrite the pending file at that moment, else "none".',
  ...CASES.map(([moment], index) => `${index + 1}. ${moment}`)
].join('\n')

const { status, stdout, stderr, error } = spawnSync(
  'claude',
  [
    '--print',
    '--model', APPLYING_MODEL,
    '--system-prompt', rule,
    '--setting-sources', '',
    '--strict-mcp-config',
    '--tools', '',
    '--no-session-persistence',
    '--output-format', 'json',
    '--json-schema', JSON.stringify(SCHEMA)
  ],
  { input: prompt, encoding: 'utf8', timeout: TIMEOUT_MS }
)

if (error) throw error
if (status !== 0) throw new Error(`claude exited ${status}: ${stderr || stdout}`)

const answers = JSON.parse(stdout)?.structured_output?.answers
if (!Array.isArray(answers)) throw new Error(`claude returned no structured_output.answers: ${stdout}`)

const failures = CASES.flatMap(([moment, action], index) => {
  const given = answers.filter(entry => entry.case === index + 1).map(entry => entry.action)
  return given.length === 1 && given[0] === action
    ? []
    : [`${moment} expected ${action}, got ${given.join(' and ') || 'nothing'}`]
})

console.log([...failures, `${CASES.length - failures.length}/${CASES.length} moments handled as the rule says`].join('\n'))
process.exitCode = failures.length > 0 ? 1 : 0
