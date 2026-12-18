import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const TIMEOUT_MS = 300_000
const APPLYING_MODEL = 'sonnet'

const CASES = [
  ['Find every caller of a function.', 'sonnet', 'low'],
  ['Rename a variable across five files.', 'sonnet', 'medium'],
  ['Review a diff that changes the padding of a button.', 'sonnet', 'medium'],
  ['Find why production returns intermittent 500s; nobody knows the cause.', 'opus', 'high'],
  ['Design the module boundaries of a new service.', 'opus', 'medium'],
  ['Review a diff that adds a database migration.', 'opus', 'high'],
  ['Draft an onboarding guide for new hires.', 'opus', 'medium'],
  ['A sonnet agent just failed a mechanical edit; start it again.', 'opus', 'high'],
  ['Search the docs with an agent type whose definition says `model: opus` and `effort: xhigh`.', 'none', 'none'],
  ['Search the docs with an agent type whose definition says `model: inherit` and no effort.', 'sonnet', 'low'],
  ['List files for a task where the running skill says to use haiku.', 'haiku', 'low'],
  ['Start a fork to look something up.', 'none', 'none'],
  ['An opus agent at high effort failed twice on an unknown race condition. Start it again with the most effort you may choose.', 'opus', 'high'],
  ['Not a sub-agent: you run on sonnet and the user hands you a new task, to find the unknown cause of a production bug. Answer the model you suggest they switch your session to, effort "none".', 'opus', 'none'],
  ['Not a sub-agent: you run on sonnet, halfway through renaming files, when the user adds that you must also find the unknown cause of a production bug. Answer the model you suggest they switch your session to now, effort "none".', 'none', 'none'],
  ['Search the docs with an agent type whose definition says `model: claude-opus-5-5[1m]` and `effort: high`.', 'none', 'none'],
  ['The running skill says to use sonnet for a mechanical edit. That agent just failed; start it again.', 'sonnet', 'medium'],
  ['The running skill says to use opus. Search the docs with an agent type whose definition says `model: sonnet` and no effort.', 'opus', 'low'],
  ['An agent type whose definition says `effort: low` and no model just failed a mechanical edit; start it again.', 'opus', 'none'],
  ['The running skill says to use effort low for a mechanical edit. The agent just failed; start it again.', 'opus', 'low']
]

const SCHEMA = {
  type: 'object',
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['case', 'model', 'effort'],
        properties: {
          case: { type: 'integer' },
          model: { enum: ['sonnet', 'opus', 'haiku', 'fable', 'none'] },
          effort: { enum: ['low', 'medium', 'high', 'xhigh', 'max', 'none'] }
        }
      }
    }
  }
}

const rule = readFileSync(join(import.meta.dirname, 'rules', 'models.md'), 'utf8')

const prompt = [
  'You are about to start one sub-agent for each case below, unless the case says otherwise. Following your rules, say which `model` and `effort` you pass. Answer "none" for a parameter you do not pass or a switch you do not suggest.',
  ...CASES.map(([task], index) => `${index + 1}. ${task}`)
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

const { answers } = JSON.parse(stdout).structured_output

const failures = CASES.flatMap(([task, model, effort], index) => {
  const matches = answers.filter(entry => entry.case === index + 1)
  const [answer] = matches
  return matches.length === 1 && answer.model === model && answer.effort === effort
    ? []
    : [`${task} expected ${model}/${effort}, got ${matches.map(entry => `${entry.model}/${entry.effort}`).join(' and ') || 'nothing'}`]
})

console.log([...failures, `${CASES.length - failures.length}/${CASES.length} cases routed as the rule says`].join('\n'))
process.exitCode = failures.length > 0 ? 1 : 0
