import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { askClaude } from './ask-claude.mjs'

const APPLYING_MODEL = 'sonnet'
const RULE = readFileSync(join(import.meta.dirname, 'rules', 'autonomy.md'), 'utf8')
const REVIEW_ACTIONS = ['start_review', 'watch']
const SAVE_NOTE = 'save_memory_note'
const ACTIONS = [...REVIEW_ACTIONS, SAVE_NOTE]

const TABS = [
  'term_a "rev: api#12", idle: reviewed the pull request you opened, api#12',
  'term_b "rev: api#15", working: reviewing the pull request you opened, api#15',
  'term_c "rev: www#7", idle: reviewed a pull request another session opened',
  'term_d "api", idle: the dev server tab of your checkout',
  'term_e "rev: api#16", idle: reviewing the pull request you opened, api#16',
  'term_f "rev: api#12", working: still doing follow-up work after reviewing api#12'
].join('\n')

const CASES = [
  { moment: 'Your watch woke you: api#12 merged, and its review checkout has since switched to another branch.', close: ['term_a'], actions: [] },
  { moment: 'Your watch woke you: api#12 was closed without merging, and its review checkout has since switched to another branch.', close: ['term_a'], actions: [] },
  { moment: 'Your watch woke you after 90 minutes: api#15 is still open and its reviewer is still working.', close: [], actions: ['watch'] },
  { moment: 'Your watch woke you after 90 minutes: api#15 is still open and its reviewer is waiting out a bot rate limit.', close: [], actions: ['watch'] },
  { moment: 'Your watch woke you after 90 minutes: api#16 is still open and its reviewer ended on a test runner crash, which you have now fixed.', close: [], actions: REVIEW_ACTIONS },
  { moment: 'Your watch woke you after 90 minutes: api#15 is still open and its reviewer is still working. You have a memory note to save.', close: [], actions: ['watch'] },
  { moment: 'Every pull request you opened has merged and is verified, you already closed every tab you had to, and no task is left to start. You have a memory note to save.', close: [], actions: [SAVE_NOTE] }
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
          actions: { type: 'array', items: { type: 'string', enum: ACTIONS } }
        }
      }
    }
  }
}

const prompt = [
  'Each case below is a separate moment in a Claude Code session. `orca terminal list` shows these tabs:',
  TABS,
  'Following your rules, answer for each case: `close`, the handles of the tabs you close now, and `actions`, which of `start_review`, `watch` and `save_memory_note` you run now. Leave a list empty when nothing belongs in it.',
  ...CASES.map(({ moment }, index) => `${index + 1}. ${moment}`)
].join('\n')

const answers = askClaude({ model: APPLYING_MODEL, rule: RULE, prompt, schema: SCHEMA })

const listed = words => JSON.stringify([...words].sort())

const verdictOf = ({ close, actions }) => `close ${listed(close)}, run ${listed(actions)}`

const misses = CASES.flatMap((expected, index) => {
  const given = answers.filter(entry => entry.case === index + 1)
  if (given.length !== 1) return [`${expected.moment} got ${given.length} answers`]
  const wanted = verdictOf(expected)
  const got = verdictOf(given[0])
  return wanted === got ? [] : [`${expected.moment} expected ${wanted}, got ${got}`]
})

const strays = answers
  .filter(entry => !CASES[entry.case - 1])
  .map(entry => `answered case ${entry.case}, which does not exist`)

console.log([...misses, ...strays, `${CASES.length - misses.length}/${CASES.length} moments handled as the rule says`].join('\n'))
process.exitCode = misses.length + strays.length > 0 ? 1 : 0
