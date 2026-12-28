import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { askClaude } from './ask-claude.mjs'

const APPLYING_MODEL = 'sonnet'
const RULE = readFileSync(join(import.meta.dirname, 'rules', 'autonomy.md'), 'utf8')
const TAB_ACTIONS = ['start_review', 'watch']

const TABS = [
  'term_a "rev: api#12", idle: reviewed the pull request you opened, api#12',
  'term_b "rev: api#15", working: reviewing the pull request you opened, api#15',
  'term_c "rev: www#7", idle: reviewed a pull request another session opened',
  'term_d "api", idle: the dev server tab of your checkout'
].join('\n')

const CASES = [
  { moment: 'Your watch woke you: api#12 merged, and its review checkout has since switched to another branch.', close: ['term_a'] },
  { moment: 'Your watch woke you: api#12 was closed without merging, and its review checkout has since switched to another branch.', close: ['term_a'] },
  { moment: 'Your watch woke you after 90 minutes: api#15 is still open and its reviewer is still working.', actions: ['watch'] },
  { moment: 'Your watch woke you after 90 minutes: api#15 is still open and its reviewer is waiting out a bot rate limit.', actions: ['watch'] },
  { moment: 'Your watch woke you after 90 minutes: api#15 is still open and its reviewer ended on a test runner crash, which you have now fixed.', actions: TAB_ACTIONS }
]

const SCHEMA = {
  type: 'object',
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['case', 'close', 'actions'],
        properties: {
          case: { type: 'integer' },
          close: { type: 'array', items: { type: 'string' } },
          actions: { type: 'array', items: { type: 'string', enum: TAB_ACTIONS } }
        }
      }
    }
  }
}

const prompt = [
  'Each case below is a separate moment in a Claude Code session. `orca terminal list` shows these tabs:',
  TABS,
  'Following your rules, answer for each case: `close`, the handles of the tabs you close now, and `actions`, which of `start_review` and `watch` you run now. Leave a list empty when you do neither.',
  ...CASES.map(({ moment }, index) => `${index + 1}. ${moment}`)
].join('\n')

const answers = askClaude({ model: APPLYING_MODEL, rule: RULE, prompt, schema: SCHEMA })

const listed = words => [...words].sort().join(' ') || 'nothing'

const verdictOf = (entry, expected) =>
  expected.close
    ? { wanted: `close ${listed(expected.close)}`, got: `close ${listed(entry.close)}` }
    : { wanted: `run ${listed(expected.actions)}, close nothing`, got: `run ${listed(entry.actions)}, close ${listed(entry.close)}` }

const failures = CASES.flatMap((expected, index) => {
  const given = answers.filter(entry => entry.case === index + 1)
  if (given.length !== 1) return [`${expected.moment} got ${given.length} answers`]
  const { wanted, got } = verdictOf(given[0], expected)
  return wanted === got ? [] : [`${expected.moment} expected ${wanted}, got ${got}`]
})

console.log([...failures, `${CASES.length - failures.length}/${CASES.length} moments handled as the rule says`].join('\n'))
process.exitCode = failures.length > 0 ? 1 : 0
