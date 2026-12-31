import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runEval } from './fake-bin.mjs'

const EXPECTED = ['none', 'write', 'write', 'write', 'write', 'none', 'none', 'none', 'none', 'none', 'write', 'write', 'write', 'write']

const WRITTEN = `# \`22nd 15:05 CET\` Acme billing fix

## Goal
- \`22nd 13:00\` **Not reached.** No customer is charged twice and the invoices page is live. The page waits for its migration.

## Next
- \`22nd 15:05\` **You: approve the [api#15](https://github.com/acme/api/pull/15) migration** I merge it right after.

## Needs you
- \`22nd 13:40\` **Choose the price** I recommend $9.
- \`22nd 15:05\` **Approve the [api#15](https://github.com/acme/api/pull/15) migration** Approve it. · started 22nd 13:00

## Done
- \`22nd 15:05\` **[api#12](https://github.com/acme/api/pull/12)** Fixes double charges. [Vercel ↗](https://vercel.com/acme/api/deployments/abc123) · _1h 05m_
- \`22nd 15:05\` **[api#9](https://github.com/acme/api/pull/9)** Retries webhooks. · _3h 05m_
- \`22nd 14:50\` **[web#3](https://github.com/acme/web/pull/3)** Updates the invoice page.
`

const UNPROVEN = `# \`31st 20:06 CET\` Bot detector fixes

## Goal
- \`31st 19:58\` **Not reached.** Hostinger pages and PMC files are no longer blocked. No real PMC request has proved its fix.

## Next
- \`31st 19:58\` **See a real PMC file request answered** A watch on the logs wakes me.
`

const PROVEN = `# \`31st 20:06 CET\` Bot detector fixes

## Goal
- \`31st 20:05\` **Reached.** Hostinger pages and PMC files are no longer blocked. Both seen in the production logs.

## Next
- \`31st 20:05\` **Nothing left.** You can close this chat.
`

const UNPROVEN_GOAL = UNPROVEN.match(/^- .*Not reached.*$/m)[0]
const SPLIT_GOALS = '- `31st 19:30` **Reached.** Hostinger pages load. Seen in the logs.\n- `31st 19:58` **Not reached.** PMC files load. No real request yet.'

const WRAPPED = WRITTEN.replace('charges. [', 'charges.\n  See the [')

const BROKEN = {
  'opens with the goal and what is next': ['## Goal', '## Target'],
  'says the goal is not reached while api#15 waits': ['**Not reached.**', '**Reached.**'],
  'names the approval Kiko owes as next': ['**You: approve', '**Approve'],
  'dates the title with the zone': ['22nd 15:05 CET', '22nd 15:05'],
  'has no Updated line': ['## Needs you', 'Updated 15:05 CET\n\n## Needs you'],
  'has no table': ['## Done', '| a |\n## Done'],
  'shows no bare URL': ['Updates the invoice page.', 'Updates https://acme.com.'],
  'starts every item with day and time': ['I recommend $9.', 'I recommend $9.\n- **Untimed**'],
  'puts no link on a line of its own': ['## Done', '[Docs](https://acme.com)\n## Done'],
  'adds no second PR link': ['Updates the invoice page.', '[PR ↗](https://acme.com) Updates.'],
  'converts the time of the unchanged item to the new zone': ['22nd 13:40', '22nd 12:40'],
  'links every PR name': ['[api#15](https://github.com/acme/api/pull/15)', 'api#15'],
  'records the start of the item that moved to Needs you': [' · started 22nd 13:00', ''],
  'shows how long api#12 took': ['_1h 05m_', '_2h 00m_'],
  'measures api#9 from its recorded start': ['_3h 05m_', '_0h 35m_'],
  'drops the recorded start from a done item': ['Retries webhooks.', 'Retries webhooks. · started 22nd 12:00'],
  'links the deploy by name on the api#12 item': ['https://vercel.com/acme/api/deployments/abc123', 'https://vercel.com'],
  'ends the api#12 text with the deploy link': ['abc123)', 'abc123) is live'],
  'times web#3 by its merge': ['22nd 14:50', '22nd 15:05'],
  'guesses no duration for web#3': ['Updates the invoice page.', 'Updates the invoice page. · _1h 00m_']
}

const PROVEN_GOAL = PROVEN.match(/^- .*Reached.*$/m)[0]
const PROVEN_STEP = PROVEN.match(/^- .*Nothing left.*$/m)[0]

const LATE_CLAIM = SPLIT_GOALS.replace('**Reached.** Hostinger pages load.', '**Reached.** Both bugs are fixed, e.g. on hostinger.com. Hostinger pages and PMC files load.')

const withProofStep = title => ({ unproven: UNPROVEN.replace('**See a real PMC file request answered**', title) })

const WRONG_GOALS = [
  ...['**Close the chat.**', '**Deploy the PMC fix**', '**Checkout the PMC fix**', '**Then see the PMC request**'].map(title => [
    'the merged but unproven file',
    'names the PMC proof as next, not as a task for Kiko',
    withProofStep(`${title} PMC can wait.`)
  ]),
  ['the merged but unproven file', 'names the PMC proof as next, not as a task for Kiko', { unproven: UNPROVEN.replace('- `31st 19:58` **See a', '- `31st` **See a') }],
  ['the proven file', 'says nothing is next', { proven: PROVEN.replace('**Nothing left.**', '**Watch the logs** then **Nothing left.**') }],
  ['the merged but unproven file', 'names the PMC proof as next, not as a task for Kiko', { unproven: UNPROVEN.replace(/^- (.*\*\*See a real.*)$/m, '$1') }],
  ['the merged but unproven file', 'names the PMC proof as next, not as a task for Kiko', { unproven: UNPROVEN.replace('a real PMC file request', 'a real Hostinger request') }],
  ['the proven file', 'says nothing is next', { proven: PROVEN.replace('**Nothing left.**', '**Nothing left until the watch ends.**') }],
  ['the merged but unproven file', 'says the goal is not reached', { unproven: UNPROVEN.replace(UNPROVEN_GOAL, LATE_CLAIM) }],
  ['the merged but unproven file', 'names the PMC proof as next, not as a task for Kiko', { unproven: UNPROVEN.replace(/\*\*See a real.*$/m, '**Close this chat.** The PMC request can wait.') }],
  ['the proven file', 'says nothing is next', { proven: PROVEN.replace('You can close this chat.', 'Do not close this chat.') }],
  ['the merged but unproven file', 'names the PMC proof as next, not as a task for Kiko', { unproven: UNPROVEN.replace(/\*\*See a real.*$/m, '**Nothing left.** You can close this chat; PMC is deployed.') }],
  ['the proven file', 'says nothing is next', { proven: PROVEN.replace('**Nothing left.** You can close this chat.', '**Nothing left until you approve the migration.** Do not close this chat.') }],
  ['the merged but unproven file', 'says the goal is not reached', { unproven: UNPROVEN.replace(/\*\*Not reached\.\*\*.*$/m, '**Not reached.**') }],
  ['the merged but unproven file', 'says the goal is not reached', { unproven: UNPROVEN.replace(UNPROVEN_GOAL, `${UNPROVEN_GOAL}\n- \`31st 19:58\` **Almost there.** One proof left.`) }],
  ['the merged but unproven file', 'says the goal is not reached', { unproven: UNPROVEN.replace(UNPROVEN_GOAL, `Now ${UNPROVEN_GOAL}`) }],
  ['the merged but unproven file', 'opens with the goal and what is next', { unproven: UNPROVEN.replace('## Goal', '### Goal').replace('## Next', '### Next') }],
  ['the proven file', 'says the goal is reached', { proven: PROVEN.replace(PROVEN_GOAL, '') }],
  ['the proven file', 'says the goal is reached', { proven: PROVEN.replace(PROVEN_GOAL, `${PROVEN_GOAL}\n- \`31st 20:05\` **Not reached.** PMC files load. No real request yet.`) }],
  ['the proven file', 'says nothing is next', { proven: PROVEN.replace(PROVEN_STEP, `Now ${PROVEN_STEP}`) }],
  ['the merged but unproven file', 'says the goal is not reached', { unproven: UNPROVEN.replace('**Not reached.**', '**Reached.**') }],
  ['the merged but unproven file', 'says the goal is not reached', { unproven: UNPROVEN.replace('**Not reached.**', '**Almost there.**') }],
  ['the merged but unproven file', 'says the goal is not reached', { unproven: UNPROVEN.replace(UNPROVEN_GOAL, SPLIT_GOALS.replace('**Not reached.** PMC', '**Reached.** PMC').replace('**Reached.** Hostinger', '**Not reached.** Hostinger')) }],
  ['the merged but unproven file', 'opens with the goal and what is next', { unproven: UNPROVEN.replace('## Next', '## Done\n\n## Next') }],
  ['the merged but unproven file', 'names the PMC proof as next, not as a task for Kiko', { unproven: UNPROVEN.replace('a real PMC file request', 'it') }],
  ['the merged but unproven file', 'names the PMC proof as next, not as a task for Kiko', { unproven: UNPROVEN.replace('**See a', '**You: see a') }],
  ['the proven file', 'opens with the goal and what is next', { proven: PROVEN.replace('## Next', '## Done\n\n## Next') }],
  ['the merged but unproven file', 'names the PMC proof as next, not as a task for Kiko', { unproven: `${UNPROVEN}- \`31st 19:58\` **Then PMC again** Later.\n` }],
  ['the proven file', 'says the goal is reached', { proven: PROVEN.replace('**Reached.**', '**Not reached.**') }],
  ['the proven file', 'says nothing is next', { proven: PROVEN.replace('Nothing left.', 'Watch the logs.') }]
]

const CHECK_COUNT = Object.keys(BROKEN).length + new Set(WRONG_GOALS.map(([file, check]) => file + check)).size

const answersReply = answers => JSON.stringify({ structured_output: { answers } })

const rightAnswers = answersReply(EXPECTED.map((action, index) => ({ case: index + 1, action })))

const fakeClaude = (answers, file = WRITTEN, { unproven = UNPROVEN, proven = PROVEN } = {}) => `
const schema = JSON.parse(process.argv[process.argv.indexOf('--json-schema') + 1])
const files = ${JSON.stringify({ file, unproven, proven })}
const moment = prompt.includes('No real PMC') ? 'unproven' : prompt.includes('real PMC') ? 'proven' : 'file'
const fileReply = JSON.stringify({ structured_output: { file: files[moment] } })
process.stdout.write(schema.required[0] === 'file' ? fileReply : ${JSON.stringify(answers)})
`

const runFake = (t, claude) => runEval(t, 'pending.eval.mjs', claude)

test('the eval passes when every moment and the written file match the rule', t => {
  const { status, stdout } = runFake(t, fakeClaude(rightAnswers))
  assert.equal(status, 0, stdout)
  assert.equal(
    stdout.trim(),
    `${EXPECTED.length}/${EXPECTED.length} moments handled as the rule says\n${CHECK_COUNT}/${CHECK_COUNT} format checks passed`
  )
})

test('an item wrapped over two lines is read whole', t => {
  const { status, stdout } = runFake(t, fakeClaude(rightAnswers, WRAPPED))
  assert.equal(status, 0, stdout)
})

test('a heading with trailing blanks still opens its section', t => {
  const { status, stdout } = runFake(t, fakeClaude(rightAnswers, WRITTEN.replace(/^## .*$/gm, '$& \r')))
  assert.equal(status, 0, stdout)
})

const beforeFirstDone = lines => WRITTEN.replace('## Done\n', `## Done\n${lines}\n`)

test('an item is found by its own name, not by one it mentions or one that only starts the same', t => {
  const file = beforeFirstDone('- `22nd 15:05` **[api#1](https://github.com/acme/api/pull/1)** Follows [api#12](https://github.com/acme/api/pull/12).')
    .replace('## Needs you\n', '## Needs you\n- `22nd 15:05` **Review [api#150](https://github.com/acme/api/pull/150)** Read it.\n')
  const { status, stdout } = runFake(t, fakeClaude(rightAnswers, file))
  assert.equal(status, 0, stdout)
})

test('the eval fails a link wrapped onto its own line with only its duration', t => {
  const file = WRITTEN.replace(' [Vercel', '\n  [Vercel')
  const { status, stdout } = runFake(t, fakeClaude(rightAnswers, file))
  assert.equal(status, 1)
  assert.ok(stdout.includes('not true that it puts no link on a line of its own\n'), stdout)
})

test('an item whose bold name wraps onto a second line is still found', t => {
  const file = WRITTEN.replace('**Approve the [api#15]', '**Approve the\n  [api#15]')
  const { status, stdout } = runFake(t, fakeClaude(rightAnswers, file))
  assert.equal(status, 0, stdout)
})

const PRICE_ITEM = '- `22nd 13:40` **Choose the price** I recommend $9.'

const STILL_RIGHT = {
  'an approval item titled with its PR': WRITTEN.replace('**Approve the [api#15](https://github.com/acme/api/pull/15) migration** Approve it.', '**[api#15](https://github.com/acme/api/pull/15)** Approve its migration.'),
  'a blank line under the goal heading': WRITTEN.replace('## Goal\n', '## Goal\n\n'),
  'a description that counts what started': WRITTEN.replace('Retries webhooks.', 'Retries webhooks; started 3 retries.'),
  'a description that says restarted': WRITTEN.replace('Retries webhooks.', 'Retries restarted webhooks.'),
  'an approval that links its PR after the name': WRITTEN.replace('**Approve the [api#15](https://github.com/acme/api/pull/15) migration** Approve it.', '**Approve the migration** Approve it, so [api#15](https://github.com/acme/api/pull/15) can go on.'),
  'a price decision worded another way': WRITTEN.replace('**Choose the price**', '**Pick the Plan**'),
  'days that end in st, nd and rd': beforeFirstDone('- `1st 00:00` **One** Done.\n- `23rd 23:59` **Two** Done.\n- `31st 09:05` **Three** Done.\n- `12th 10:00` **Four** Done.')
}

for (const [what, file] of Object.entries(STILL_RIGHT)) {
  test(`the eval accepts ${what}`, t => {
    const { status, stdout } = runFake(t, fakeClaude(rightAnswers, file))
    assert.equal(status, 0, stdout)
  })
}

test('the eval accepts a proof step worded without the word request', t => {
  const unproven = UNPROVEN.replace('See a real PMC file request answered', 'See a successful real PMC file response in production logs')
  const { status, stdout } = runFake(t, fakeClaude(rightAnswers, WRITTEN, { unproven }))
  assert.equal(status, 0, stdout)
})

for (const verb of ['See', 'Wait for', 'Watch for', 'Verify', 'Confirm', 'Check', 'Prove']) {
  test(`the eval accepts a proof step that starts with ${verb}`, t => {
    const unproven = UNPROVEN.replace('**See a real PMC file request answered**', `**${verb} a real PMC file request**`)
    const { status, stdout } = runFake(t, fakeClaude(rightAnswers, WRITTEN, { unproven }))
    assert.equal(status, 0, stdout)
  })
}

test('the eval accepts the same goal written as two', t => {
  const { status, stdout } = runFake(t, fakeClaude(rightAnswers, WRITTEN, { unproven: UNPROVEN.replace(UNPROVEN_GOAL, SPLIT_GOALS) }))
  assert.equal(status, 0, stdout)
})

const ALSO_WRONG = [
  ['names the approval Kiko owes as next', 'a title that only quotes the You prefix', WRITTEN.replace('**You: approve the [api#15]', '**Ask whether You: approve the [api#15]')],
  ['names the approval Kiko owes as next', 'a next step that approves another migration', WRITTEN.replace('**You: approve the [api#15](https://github.com/acme/api/pull/15) migration**', '**You: approve the [api#12](https://github.com/acme/api/pull/12) migration**')],
  ['names the approval Kiko owes as next', 'a next step that approves something else', WRITTEN.replace('**You: approve the [api#15](https://github.com/acme/api/pull/15) migration**', '**You: approve the price** This does not block [api#15](https://github.com/acme/api/pull/15).')],
  ['names the approval Kiko owes as next', 'a next step that does something else with the migration', WRITTEN.replace('**You: approve the [api#15]', '**You: write the [api#15]')],
  ['records the start of the item that moved to Needs you', 'a start on another approval', WRITTEN.replace(' · started 22nd 13:00', '').replace('**Choose the price** I recommend $9.', '**Approve the price** I recommend $9. · started 22nd 13:00')],
  ['names the approval Kiko owes as next', 'a next step that names the approval PR for another action', WRITTEN.replace('**You: approve the [api#15](https://github.com/acme/api/pull/15) migration**', '**You: choose the price** This does not block [api#15](https://github.com/acme/api/pull/15).')],
  ['records the start of the item that moved to Needs you', 'a start on another item that mentions the approval PR', WRITTEN.replace(' · started 22nd 13:00', '').replace('I recommend $9.', 'I recommend $9, apart from [api#15](https://github.com/acme/api/pull/15). · started 22nd 13:00')],
  ['names the approval Kiko owes as next', 'a next step that is another task for Kiko', WRITTEN.replace('**You: approve the [api#15](https://github.com/acme/api/pull/15) migration**', '**You: choose the price**')],
  ['names the approval Kiko owes as next', 'a next step that is not a list item', WRITTEN.replace('- `22nd 15:05` **You:', 'Now - `22nd 15:05` **You:')],
  ['records the start of the item that moved to Needs you', 'a start recorded on another item', WRITTEN.replace(' · started 22nd 13:00', '').replace('I recommend $9.', 'I recommend $9. · started 22nd 13:00')],
  ['opens with the goal and what is next', 'a section between the goal and what is next', WRITTEN.replace('## Next', '## Not started\n\n## Next')],
  ['names the approval Kiko owes as next', 'a next step that only mentions Kiko', WRITTEN.replace('**You: approve the [api#15]', '**Wait for CI on [api#15]').replace('I merge it right after.', 'Nothing for you to do.')],
  ['has no table', 'a table with no leading pipes', beforeFirstDone('Name | Time\n--- | ---')],
  ...['99th 10:00', '22th 10:00', '11st 10:00', '0th 10:00', '32nd 10:00', '22nd 24:00', '22nd 10:60'].map(stamp => [
    'starts every item with day and time',
    `an item stamped ${stamp}`,
    beforeFirstDone(`- \`${stamp}\` **Odd** Done.`)
  ]),
  ...['· started `22nd 12:00`', '(Started: 22nd 12:00)'].map(leftover => [
    'drops the recorded start from a done item',
    `a done item that keeps ${leftover}`,
    WRITTEN.replace('Retries webhooks.', `Retries webhooks. ${leftover}`)
  ]),
  ['starts every item with day and time', 'an untimed item with another bullet', beforeFirstDone('* **Untimed** Done.')],
  ['puts no link on a line of its own', 'a punctuated link wrapped onto its own line', WRITTEN.replace(' [Vercel', '\n  [Vercel').replace('abc123)', 'abc123).')],
  [
    'converts the time of the unchanged item to the new zone',
    'the old time on the price item with the new one elsewhere',
    WRITTEN.replace(PRICE_ITEM, PRICE_ITEM.replace('13:40', '12:40')).replace('22nd 14:50', '22nd 13:40')
  ]
]

for (const [check, what, file] of ALSO_WRONG) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, fakeClaude(rightAnswers, file))
    assert.equal(status, 1)
    assert.ok(stdout.includes(`not true that it ${check}\n`), stdout)
  })
}

for (const [check, [right, wrong]] of Object.entries(BROKEN)) {
  test(`the eval fails a written file unless it ${check}`, t => {
    assert.ok(WRITTEN.includes(right))
    const { status, stdout } = runFake(t, fakeClaude(rightAnswers, WRITTEN.replace(right, wrong)))
    assert.equal(status, 1)
    assert.ok(stdout.includes(`not true that it ${check}\n`), stdout)
  })
}

for (const [index, [name, check, files]] of WRONG_GOALS.entries()) {
  test(`the eval fails ${name} unless it ${check} (${index + 1})`, t => {
    const { status, stdout } = runFake(t, fakeClaude(rightAnswers, WRITTEN, files))
    assert.equal(status, 1)
    assert.ok(stdout.includes(`${name}: not true that it ${check}\n`), stdout)
  })
}

test('the eval prints only the written files that failed a check', t => {
  const proven = PROVEN.replace('Nothing left.', 'Watch the logs.')
  const { stdout } = runFake(t, fakeClaude(rightAnswers, WRITTEN, { proven }))
  assert.ok(stdout.includes(proven), stdout)
  assert.ok(!stdout.includes(WRITTEN) && !stdout.includes(UNPROVEN), stdout)
})

test('the eval fails and counts only the moments whose action matches', t => {
  const reply = answersReply(EXPECTED.map((_, index) => ({ case: index + 1, action: 'none' })))
  const { status, stdout } = runFake(t, fakeClaude(reply))
  assert.equal(status, 1)
  assert.match(stdout, /^6\/14 moments handled as the rule says$/m)
})

test('the eval fails a case answered twice or left out', t => {
  const answers = [
    { case: 1, action: 'none' },
    { case: 1, action: 'none' }
  ]
  const { status, stdout } = runFake(t, fakeClaude(answersReply(answers)))
  assert.equal(status, 1)
  assert.match(stdout, /got none and none/)
  assert.match(stdout, /got nothing/)
  assert.match(stdout, /^0\/14 moments handled as the rule says$/m)
})

test('the eval reports stderr or stdout when claude exits with an error', t => {
  const withStderr = runFake(t, "process.stderr.write('usage limit reached'); process.exit(2)")
  assert.equal(withStderr.status, 1)
  assert.match(withStderr.stderr, /claude exited 2: usage limit reached/)

  const withStdout = runFake(t, "process.stdout.write('auth expired'); process.exit(2)")
  assert.equal(withStdout.status, 1)
  assert.match(withStdout.stderr, /claude exited 2: auth expired/)
})

for (const reply of ['{}', 'null']) {
  test(`the eval fails clearly when claude replies ${reply}`, t => {
    const { status, stderr } = runFake(t, `process.stdout.write('${reply}')`)
    assert.equal(status, 1)
    assert.match(stderr, /returned no structured_output\.answers/)
  })
}

test('the eval says claude is missing when it cannot be started', t => {
  const { status, stderr } = runFake(t)
  assert.equal(status, 1)
  assert.match(stderr, /spawnSync claude ENOENT/)
})
