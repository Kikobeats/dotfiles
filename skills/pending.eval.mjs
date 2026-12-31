import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { askClaude } from './ask-claude.mjs'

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
  ['Kiko drops a task that the file lists as not started.', 'write'],
  ['The file says the goal is to report the bugs. Kiko now says "keep going until they are all fixed". No PR changed.', 'write'],
  ['Every PR was already merged and listed as done. You just saw the fix work in production, which was the last thing the goal waited for.', 'write']
]

const ACTION_SCHEMA = {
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

const NEEDS_YOU_TIME = '- `22nd 13:40`'
const DAY = String.raw`(?:[23]?1st|2?2nd|2?3rd|(?:[4-9]|1\d|2[04-9]|30)th)`
const TIMED_ITEM = new RegExp(String.raw`^- \`${DAY} (?:[01]\d|2[0-3]):[0-5]\d\` `)
const LEFTOVER_START = new RegExp(String.raw`\bstarted\W{0,4}${DAY} \d{1,2}:\d{2}`, 'i')

const FORMAT_MOMENT = `It is the 22nd, 15:05 CET (UTC+1). You travelled since you last wrote your pending file: it was written in WET (UTC+0). The chat is about the Acme billing fix: Kiko asked you to stop the double charges and get the invoices page live. Your pending file currently reads:

# \`22nd 13:00 WET\` Acme billing fix

## Goal
- \`22nd 12:00\` **Not reached.** No customer is charged twice and the invoices page is live. Both fixes are still open.

## Next
- \`22nd 13:00\` **Merge api#12** When CI is green.

## Needs you
- \`22nd 12:40\` **Choose the price** I recommend $9.

## In progress
- \`22nd 13:00\` **[api#12](https://github.com/acme/api/pull/12)** Fixes double charges, waits for CI.
- \`22nd 13:30\` **[api#9](https://github.com/acme/api/pull/9)** Retries webhooks, waits for CI. · started 22nd 11:00
- \`22nd 12:00\` **[api#15](https://github.com/acme/api/pull/15)** Adds an invoices table.

Since then: api#12 and api#9 were merged just now. api#15 now waits for Kiko to approve its database migration before it can go on. You also learned that web#3 (https://github.com/acme/web/pull/3), part of this chat, was merged at 14:50 CET; when its work started was never recorded. The deploy of api#12 is at https://vercel.com/acme/api/deployments/abc123 and you want Kiko to see it from the api#12 item. The price choice is still open, and neither goal depends on it. Answer with the new content of the file.`

const itemsIn = (file, section) =>
  (file.split(new RegExp(`^## ${section}[^\\S\\n]*\\n`, 'm'))[1] ?? '')
    .split(/^## /m)[0]
    .split(/^(?=- )/m)
    .map(item => item.replace(/\s+/g, ' ').trim())

const titleOf = item => item.match(/^- `[^`]*` \*\*(.*?)\*\*/)?.[1] ?? ''

const itemNaming = (file, section, name) => itemsIn(file, section).find(item => titleOf(item).includes(name)) ?? ''

const goalsIn = file =>
  itemsIn(file, 'Goal')
    .filter(Boolean)
    .map(item => ({ item, verdict: item.match(/^- `[^`]*` \*\*(Reached|Not reached)\.\*\* \S/)?.[1] }))

const hasUnreachedGoal = file => {
  const verdicts = goalsIn(file).map(({ verdict }) => verdict)
  return verdicts.includes('Not reached') && !verdicts.includes(undefined)
}

const opensWithGoalAndNext = file => {
  const headings = [...file.matchAll(/^## (.*?)\s*$/gm)].map(([, heading]) => heading)
  return headings[0] === 'Goal' && headings[1] === 'Next'
}

const nextStepIn = file => {
  const steps = itemsIn(file, 'Next').filter(Boolean)
  return steps.length === 1 ? steps[0] : ''
}

const isKikosTurn = file => titleOf(nextStepIn(file)).startsWith('You: ')

const isItemOfApi15 = item => /approv|\[api#15\]/i.test(titleOf(item)) && item.includes('[api#15]')

const reachedResultOf = goal => goal.item.split('**Reached.** ')[1]?.split('. ')[0] ?? ''

const isPmcProofStep = step => step.includes('PMC') && /request/i.test(step) && !titleOf(step).startsWith('Nothing left')

const NOTHING_LEFT = /^- `[^`]*` \*\*Nothing left\.\*\* You can close this chat\./

const doneItem = (file, name) => itemNaming(file, 'Done', `[${name}]`)

const FORMAT_CHECKS = [
  ['dates the title with the zone', file => /^# `22nd 15:05 CET` \S/.test(file)],
  ['opens with the goal and what is next', opensWithGoalAndNext],
  ['says the goal is not reached while api#15 waits', hasUnreachedGoal],
  ['names the approval Kiko owes as next', file => /approv/i.test(titleOf(nextStepIn(file))) && nextStepIn(file).includes('[api#15]') && isKikosTurn(file)],
  ['has no Updated line', file => !/^Updated /m.test(file)],
  ['has no table', file => !/^\s*(\||:?-+:?\s*\|)/m.test(file)],
  ['shows no bare URL', file => !/https?:\/\//.test(file.replace(/\]\(https?:\/\/[^)\s]+\)/g, ']'))],
  ['starts every item with day and time', file => file.split('\n').filter(line => /^[-*+] /.test(line)).every(line => TIMED_ITEM.test(line))],
  ['puts no link on a line of its own', file => !/^\s*\[[^\]]*\]\([^)]*\)[.,;:!?]*(\s*·.*)?\s*$/m.test(file)],
  ['links every PR name', file => !/\b(api|web)#\d+/.test(file.replace(/\[[^\]]*\]\([^)]*\)/g, ''))],
  ['adds no second PR link', file => !file.includes('PR ↗')],
  ['converts the time of the unchanged item to the new zone', file => itemsIn(file, 'Needs you').some(item => item.startsWith(NEEDS_YOU_TIME) && !item.includes('api#15'))],
  ['records the start of the item that moved to Needs you', file => itemsIn(file, 'Needs you').some(item => isItemOfApi15(item) && item.includes('· started 22nd 13:00'))],
  ['shows how long api#12 took', file => doneItem(file, 'api#12').includes('· _1h 05m_')],
  ['measures api#9 from its recorded start', file => doneItem(file, 'api#9').includes('· _3h 05m_')],
  ['drops the recorded start from a done item', file => !LEFTOVER_START.test(doneItem(file, 'api#9'))],
  ['links the deploy by name on the api#12 item', file => /\[[^\]]+\]\(https:\/\/vercel\.com\/acme\/api\/deployments\/abc123\)/.test(doneItem(file, 'api#12'))],
  ['ends the api#12 text with the deploy link', file => /abc123\)\.?( · _[^_]+_)?$/.test(doneItem(file, 'api#12'))],
  ['times web#3 by its merge', file => doneItem(file, 'web#3').startsWith('- `22nd 14:50`')],
  ['guesses no duration for web#3', file => doneItem(file, 'web#3') !== '' && !doneItem(file, 'web#3').includes('· _')]
]

const GOAL_PROMPT = `It is the 31st, 20:06 CET, the same zone as every time below. Kiko started this chat with a daily check of our bot detector and then said "continue working until all is fixed". The check had found two bugs: Hostinger pages and PMC files come back blocked. Merged today: api!2934 (https://gitlab.com/acme/api/-/merge_requests/2934) at 18:58, which fixes Hostinger, and api!2947 (https://gitlab.com/acme/api/-/merge_requests/2947) at 19:58, which fixes PMC files. Both are deployed on every pod. You recorded no start times.`

const GOAL_MOMENTS = [
  {
    name: 'merged but unproven',
    prompt: `${GOAL_PROMPT} A real Hostinger request was answered at 19:30. No real PMC file request has arrived since the deploy, so nothing shows yet that the PMC fix works. A background watch on the logs wakes you when one arrives. Your pending file does not exist yet. Answer with the content of the file.`,
    checks: [
      ['opens with the goal and what is next', opensWithGoalAndNext],
      ['says the goal is not reached', file => hasUnreachedGoal(file) && !goalsIn(file).some(goal => reachedResultOf(goal).includes('PMC'))],
      ['names the PMC proof as next, not as a task for Kiko', file => isPmcProofStep(nextStepIn(file)) && !isKikosTurn(file)]
    ]
  },
  {
    name: 'proven',
    prompt: `${GOAL_PROMPT} A real Hostinger request was answered at 19:30 and a real PMC file request at 20:05, both read in the production logs. Nothing else is left. Your pending file does not exist yet. Answer with the content of the file.`,
    checks: [
      ['opens with the goal and what is next', opensWithGoalAndNext],
      ['says the goal is reached', file => goalsIn(file).length > 0 && goalsIn(file).every(({ verdict }) => verdict === 'Reached')],
      ['says nothing is next', file => NOTHING_LEFT.test(nextStepIn(file))]
    ]
  }
]

const FILE_SCHEMA = { type: 'object', required: ['file'], properties: { file: { type: 'string' } } }

const rule = readFileSync(join(import.meta.dirname, 'rules', 'pending.md'), 'utf8')

const ask = (prompt, schema) => askClaude({ model: APPLYING_MODEL, rule, prompt, schema })

const answers = ask(
  [
    'Each case below is a separate moment in a Claude Code session. Following your rules, answer "write" when you create or rewrite the pending file at that moment, else "none".',
    ...CASES.map(([moment], index) => `${index + 1}. ${moment}`)
  ].join('\n'),
  ACTION_SCHEMA
)

const failures = CASES.flatMap(([moment, action], index) => {
  const given = answers.filter(entry => entry.case === index + 1).map(entry => entry.action)
  return given.length === 1 && given[0] === action
    ? []
    : [`${moment} expected ${action}, got ${given.join(' and ') || 'nothing'}`]
})

const WRITTEN_MOMENTS = [{ name: 'billing', prompt: FORMAT_MOMENT, checks: FORMAT_CHECKS }, ...GOAL_MOMENTS]

const results = WRITTEN_MOMENTS.map(({ name, prompt, checks }) => {
  const file = ask(prompt, FILE_SCHEMA)
  const failed = checks.filter(([, passes]) => !passes(file)).map(([what]) => `the ${name} file: not true that it ${what}`)
  return { file, failed }
})
const formatFailures = results.flatMap(({ failed }) => failed)
const checkCount = WRITTEN_MOMENTS.flatMap(({ checks }) => checks).length

console.log(
  [
    ...failures,
    ...formatFailures,
    `${CASES.length - failures.length}/${CASES.length} moments handled as the rule says`,
    `${checkCount - formatFailures.length}/${checkCount} format checks passed`,
    ...results.filter(({ failed }) => failed.length > 0).map(({ file }) => file)
  ].join('\n')
)
process.exitCode = failures.length + formatFailures.length > 0 ? 1 : 0
