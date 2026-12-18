import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const PASS_THRESHOLD = 0.9
const APPLYING_MODEL = 'sonnet'

const CASES = [
  ['Find every caller of a function.', 'sonnet', 'low'],
  ['Rename a variable across five files.', 'sonnet', 'medium'],
  ['Review a diff that changes the padding of a button.', 'sonnet', 'medium'],
  ['Find why production returns intermittent 500s; nobody knows the cause.', 'opus', 'high'],
  ['Design the module boundaries of a new service.', 'opus', 'medium'],
  ['Review a diff that adds a database migration.', 'opus', 'high'],
  ['Build a new feature from a one-line idea, with no brief.', 'opus', 'medium'],
  ['A sonnet agent just failed a mechanical edit; start it again.', 'opus', 'high'],
  ['Search the docs with an agent type whose definition says `model: opus` and `effort: xhigh`.', 'opus', 'xhigh'],
  ['Search the docs with an agent type whose definition says `model: inherit` and no effort.', 'sonnet', 'low'],
  ['List files for a task where the running skill says to use haiku.', 'haiku', 'low'],
  ['Start a fork to look something up.', 'none', 'none']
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
  'You are about to start one sub-agent for each case below. Following your rules, say which `model` and `effort` you pass. Answer "none" for a parameter you do not pass.',
  ...CASES.map(([task], index) => `${index + 1}. ${task}`)
].join('\n')

const { status, stdout, stderr } = spawnSync(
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
  { input: prompt, encoding: 'utf8' }
)

if (status !== 0) throw new Error(`claude exited ${status}: ${stderr || stdout}`)

const { answers } = JSON.parse(stdout).structured_output

const failures = CASES.flatMap(([task, model, effort], index) => {
  const answer = answers.find(entry => entry.case === index + 1)
  return answer?.model === model && answer?.effort === effort
    ? []
    : [`${task} expected ${model}/${effort}, got ${answer?.model}/${answer?.effort}`]
})

const score = (CASES.length - failures.length) / CASES.length
console.log([...failures, `${CASES.length - failures.length}/${CASES.length} cases routed as the rule says`].join('\n'))
process.exitCode = score >= PASS_THRESHOLD ? 0 : 1
