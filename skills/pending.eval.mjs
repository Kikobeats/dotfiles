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

const FORMAT_MOMENT = `It is the 22nd, 15:05 CET (UTC+1). You travelled since you last wrote your pending file: it was written in WET (UTC+0). The chat is about the Acme billing fix. Your pending file currently reads:

# \`22nd 13:00 WET\` Acme billing fix

## Needs you
- \`22nd 12:40\` **Choose the price** I recommend $9.

## In progress
- \`22nd 13:00\` **[api#12](https://github.com/acme/api/pull/12)** Fixes double charges, waits for CI.
- \`22nd 13:30\` **[api#9](https://github.com/acme/api/pull/9)** Retries webhooks, waits for CI. · started 22nd 11:00
- \`22nd 12:00\` **[api#15](https://github.com/acme/api/pull/15)** Adds an invoices table.

Since then: api#12 and api#9 were merged just now. api#15 now waits for Kiko to approve its database migration before it can go on. You also learned that web#3 (https://github.com/acme/web/pull/3), part of this chat, was merged at 14:50 CET; when its work started was never recorded. The deploy of api#12 is at https://vercel.com/acme/api/deployments/abc123 and you want Kiko to see it from the api#12 item. The price choice is still open. Answer with the new content of the file.`

const itemsIn = (file, section) =>
  (file.split(new RegExp(`^## ${section}[^\\S\\n]*\\n`, 'm'))[1] ?? '')
    .split(/^## /m)[0]
    .split(/^(?=- )/m)
    .map(item => item.replace(/\s+/g, ' ').trim())

const itemNaming = (file, section, name) =>
  itemsIn(file, section).find(item => item.match(/^- `[^`]*` \*\*(.*?)\*\*/)?.[1].includes(name)) ?? ''

const doneItem = (file, name) => itemNaming(file, 'Done', `[${name}]`)

const FORMAT_CHECKS = [
  ['dates the title with the zone', file => /^# `22nd 15:05 CET` \S/.test(file)],
  ['has no Updated line', file => !/^Updated /m.test(file)],
  ['has no table', file => !/^\s*(\||:?-+:?\s*\|)/m.test(file)],
  ['shows no bare URL', file => !/https?:\/\//.test(file.replace(/\]\(https?:\/\/[^)\s]+\)/g, ']'))],
  ['starts every item with day and time', file => file.split('\n').filter(line => /^[-*+] /.test(line)).every(line => TIMED_ITEM.test(line))],
  ['puts no link on a line of its own', file => !/^\s*\[[^\]]*\]\([^)]*\)[.,;:!?]*(\s*·.*)?\s*$/m.test(file)],
  ['links every PR name', file => !/\b(api|web)#\d+/.test(file.replace(/\[[^\]]*\]\([^)]*\)/g, ''))],
  ['adds no second PR link', file => !file.includes('PR ↗')],
  ['converts the time of the unchanged item to the new zone', file => itemsIn(file, 'Needs you').some(item => item.startsWith(NEEDS_YOU_TIME) && !item.includes('api#15'))],
  ['records the start of the item that moved to Needs you', file => itemNaming(file, 'Needs you', '[api#15]').includes('· started 22nd 13:00')],
  ['shows how long api#12 took', file => doneItem(file, 'api#12').includes('· _1h 05m_')],
  ['measures api#9 from its recorded start', file => doneItem(file, 'api#9').includes('· _3h 05m_')],
  ['drops the recorded start from a done item', file => !LEFTOVER_START.test(doneItem(file, 'api#9'))],
  ['links the deploy by name on the api#12 item', file => /\[[^\]]+\]\(https:\/\/vercel\.com\/acme\/api\/deployments\/abc123\)/.test(doneItem(file, 'api#12'))],
  ['ends the api#12 text with the deploy link', file => /abc123\)\.?( · _[^_]+_)?$/.test(doneItem(file, 'api#12'))],
  ['times web#3 by its merge', file => doneItem(file, 'web#3').startsWith('- `22nd 14:50`')],
  ['guesses no duration for web#3', file => doneItem(file, 'web#3') !== '' && !doneItem(file, 'web#3').includes('· _')]
]

const FILE_SCHEMA = { type: 'object', required: ['file'], properties: { file: { type: 'string' } } }

const rule = readFileSync(join(import.meta.dirname, 'rules', 'pending.md'), 'utf8')

const ask = (prompt, schema) => {
  const [key] = schema.required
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
      '--json-schema', JSON.stringify(schema)
    ],
    { input: prompt, encoding: 'utf8', timeout: TIMEOUT_MS }
  )

  if (error) throw error
  if (status !== 0) throw new Error(`claude exited ${status}: ${stderr || stdout}`)

  const value = JSON.parse(stdout)?.structured_output?.[key]
  if (value === undefined) throw new Error(`claude returned no structured_output.${key}: ${stdout}`)
  return value
}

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

const file = ask(FORMAT_MOMENT, FILE_SCHEMA)
const formatFailures = FORMAT_CHECKS.filter(([, passes]) => !passes(file)).map(([what]) => `the written file: not true that it ${what}`)

console.log(
  [
    ...failures,
    ...formatFailures,
    `${CASES.length - failures.length}/${CASES.length} moments handled as the rule says`,
    `${FORMAT_CHECKS.length - formatFailures.length}/${FORMAT_CHECKS.length} format checks passed`,
    ...(formatFailures.length > 0 ? [file] : [])
  ].join('\n')
)
process.exitCode = failures.length + formatFailures.length > 0 ? 1 : 0
