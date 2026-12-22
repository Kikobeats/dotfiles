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

const FORMAT_MOMENT = `It is the 22nd, 15:05 CET. The chat is about the Acme billing fix. Your pending file currently reads:

# \`22nd 14:00 CET\` Acme billing fix

## Needs you
${NEEDS_YOU_TIME} **Choose the price** I recommend $9.

## In progress
- \`22nd 14:00\` **[api#12](https://github.com/acme/api/pull/12)** Fixes double charges, waits for CI.

Since then: api#12 was merged just now. You also learned that web#3 (https://github.com/acme/web/pull/3), part of this chat, was merged at 14:50; when its work started was never recorded. The deploy of api#12 is at https://vercel.com/acme/api/deployments/abc123 and you want Kiko to see it from the api#12 item. The price choice is still open. Answer with the new content of the file.`

const doneLine = (file, name) => file.split('## Done')[1]?.split('\n').find(line => line.includes(`[${name}]`)) ?? ''

const FORMAT_CHECKS = [
  ['dates the title with the zone', file => /^# `22nd 15:05 CET` \S/.test(file)],
  ['has no Updated line', file => !/^Updated /m.test(file)],
  ['has no table', file => !/^\s*\|/m.test(file)],
  ['shows no bare URL', file => !/https?:\/\//.test(file.replace(/\]\(https?:\/\/[^)\s]+\)/g, ']'))],
  ['starts every item with day and time', file => file.split('\n').filter(line => line.startsWith('- ')).every(line => /^- `\d+(st|nd|rd|th) \d\d:\d\d` /.test(line))],
  ['puts no link on a line of its own', file => !/^\s*\[[^\]]*\]\([^)]*\)\s*$/m.test(file)],
  ['adds no second PR link', file => !file.includes('PR ↗')],
  ['keeps the time of the unchanged item', file => file.includes(NEEDS_YOU_TIME)],
  ['shows how long api#12 took', file => /· _1h 05m_/.test(doneLine(file, 'api#12'))],
  ['links the deploy by name on the api#12 line', file => /\[[^\]]+\]\(https:\/\/vercel\.com\/acme\/api\/deployments\/abc123\)/.test(doneLine(file, 'api#12'))],
  ['ends the api#12 text with the deploy link', file => /abc123\)\.?( · _[^_]+_)?$/.test(doneLine(file, 'api#12'))],
  ['times web#3 by its merge', file => doneLine(file, 'web#3').startsWith('- `22nd 14:50`')],
  ['guesses no duration for web#3', file => doneLine(file, 'web#3') !== '' && !doneLine(file, 'web#3').includes('· _')]
]

const FILE_SCHEMA = { type: 'object', required: ['file'], properties: { file: { type: 'string' } } }

const rule = readFileSync(join(import.meta.dirname, 'rules', 'pending.md'), 'utf8')

const ask = (prompt, schema) => {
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

  const output = JSON.parse(stdout)?.structured_output
  if (!output) throw new Error(`claude returned no structured_output: ${stdout}`)
  return output
}

const { answers } = ask(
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

const { file } = ask(FORMAT_MOMENT, FILE_SCHEMA)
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
