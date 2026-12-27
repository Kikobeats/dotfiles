import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const EXPECTED = ['none', 'write', 'write', 'write', 'write', 'none', 'none', 'none', 'none', 'none', 'write', 'write']

const WRITTEN = `# \`22nd 15:05 CET\` Acme billing fix

## Needs you
- \`22nd 13:40\` **Choose the price** I recommend $9.
- \`22nd 15:05\` **Approve the [api#15](https://github.com/acme/api/pull/15) migration** Approve it. · started 22nd 13:00

## Done
- \`22nd 15:05\` **[api#12](https://github.com/acme/api/pull/12)** Fixes double charges. [Vercel ↗](https://vercel.com/acme/api/deployments/abc123) · _1h 05m_
- \`22nd 15:05\` **[api#9](https://github.com/acme/api/pull/9)** Retries webhooks. · _3h 05m_
- \`22nd 14:50\` **[web#3](https://github.com/acme/web/pull/3)** Updates the invoice page.
`

const WRAPPED = WRITTEN.replace('charges. [', 'charges.\n  See the [')

const BROKEN = {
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

const answersReply = answers => JSON.stringify({ structured_output: { answers } })

const rightAnswers = answersReply(EXPECTED.map((action, index) => ({ case: index + 1, action })))

const fakeClaude = (answers, file = WRITTEN) => `
const schema = JSON.parse(process.argv[process.argv.indexOf('--json-schema') + 1])
const fileReply = ${JSON.stringify(JSON.stringify({ structured_output: { file } }))}
process.stdout.write(schema.required[0] === 'file' ? fileReply : ${JSON.stringify(answers)})
`

const runEval = (t, claude) => {
  const bin = mkdtempSync(join(tmpdir(), 'pending-eval-'))
  t.after(() => rmSync(bin, { recursive: true }))
  if (claude) {
    writeFileSync(join(bin, 'claude'), `#!${process.execPath}\n${claude}\n`)
    chmodSync(join(bin, 'claude'), 0o755)
  }
  return spawnSync(process.execPath, [join(import.meta.dirname, 'pending.eval.mjs')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: bin }
  })
}

test('the eval passes when every moment and the written file match the rule', t => {
  const { status, stdout } = runEval(t, fakeClaude(rightAnswers))
  assert.equal(status, 0, stdout)
  assert.equal(
    stdout.trim(),
    `${EXPECTED.length}/${EXPECTED.length} moments handled as the rule says\n${Object.keys(BROKEN).length}/${Object.keys(BROKEN).length} format checks passed`
  )
})

test('an item wrapped over two lines is read whole', t => {
  const { status, stdout } = runEval(t, fakeClaude(rightAnswers, WRAPPED))
  assert.equal(status, 0, stdout)
})

test('a heading with trailing blanks still opens its section', t => {
  const { status, stdout } = runEval(t, fakeClaude(rightAnswers, WRITTEN.replace(/^## .*$/gm, '$& \r')))
  assert.equal(status, 0, stdout)
})

const beforeFirstDone = lines => WRITTEN.replace('## Done\n', `## Done\n${lines}\n`)

test('an item is found by its own name, not by one it mentions or one that only starts the same', t => {
  const file = beforeFirstDone('- `22nd 15:05` **[api#1](https://github.com/acme/api/pull/1)** Follows [api#12](https://github.com/acme/api/pull/12).')
    .replace('## Needs you\n', '## Needs you\n- `22nd 15:05` **Review [api#150](https://github.com/acme/api/pull/150)** Read it.\n')
  const { status, stdout } = runEval(t, fakeClaude(rightAnswers, file))
  assert.equal(status, 0, stdout)
})

test('the eval fails a link wrapped onto its own line with only its duration', t => {
  const file = WRITTEN.replace(' [Vercel', '\n  [Vercel')
  const { status, stdout } = runEval(t, fakeClaude(rightAnswers, file))
  assert.equal(status, 1)
  assert.ok(stdout.includes('not true that it puts no link on a line of its own\n'), stdout)
})

test('an item whose bold name wraps onto a second line is still found', t => {
  const file = WRITTEN.replace('**Approve the [api#15]', '**Approve the\n  [api#15]')
  const { status, stdout } = runEval(t, fakeClaude(rightAnswers, file))
  assert.equal(status, 0, stdout)
})

const PRICE_ITEM = '- `22nd 13:40` **Choose the price** I recommend $9.'

const STILL_RIGHT = {
  'a description that counts what started': WRITTEN.replace('Retries webhooks.', 'Retries webhooks; started 3 retries.'),
  'a description that says restarted': WRITTEN.replace('Retries webhooks.', 'Retries restarted webhooks.'),
  'a price decision worded another way': WRITTEN.replace('**Choose the price**', '**Pick the Plan**'),
  'days that end in st, nd and rd': beforeFirstDone('- `1st 00:00` **One** Done.\n- `23rd 23:59` **Two** Done.\n- `31st 09:05` **Three** Done.\n- `12th 10:00` **Four** Done.')
}

for (const [what, file] of Object.entries(STILL_RIGHT)) {
  test(`the eval accepts ${what}`, t => {
    const { status, stdout } = runEval(t, fakeClaude(rightAnswers, file))
    assert.equal(status, 0, stdout)
  })
}

const ALSO_WRONG = [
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
    const { status, stdout } = runEval(t, fakeClaude(rightAnswers, file))
    assert.equal(status, 1)
    assert.ok(stdout.includes(`not true that it ${check}\n`), stdout)
  })
}

for (const [check, [right, wrong]] of Object.entries(BROKEN)) {
  test(`the eval fails a written file unless it ${check}`, t => {
    assert.ok(WRITTEN.includes(right))
    const { status, stdout } = runEval(t, fakeClaude(rightAnswers, WRITTEN.replace(right, wrong)))
    assert.equal(status, 1)
    assert.ok(stdout.includes(`not true that it ${check}\n`), stdout)
  })
}

test('the eval fails and counts only the moments whose action matches', t => {
  const reply = answersReply(EXPECTED.map((_, index) => ({ case: index + 1, action: 'none' })))
  const { status, stdout } = runEval(t, fakeClaude(reply))
  assert.equal(status, 1)
  assert.match(stdout, /^6\/12 moments handled as the rule says$/m)
})

test('the eval fails a case answered twice or left out', t => {
  const answers = [
    { case: 1, action: 'none' },
    { case: 1, action: 'none' }
  ]
  const { status, stdout } = runEval(t, fakeClaude(answersReply(answers)))
  assert.equal(status, 1)
  assert.match(stdout, /got none and none/)
  assert.match(stdout, /got nothing/)
  assert.match(stdout, /^0\/12 moments handled as the rule says$/m)
})

test('the eval reports stderr or stdout when claude exits with an error', t => {
  const withStderr = runEval(t, "process.stderr.write('usage limit reached'); process.exit(2)")
  assert.equal(withStderr.status, 1)
  assert.match(withStderr.stderr, /claude exited 2: usage limit reached/)

  const withStdout = runEval(t, "process.stdout.write('auth expired'); process.exit(2)")
  assert.equal(withStdout.status, 1)
  assert.match(withStdout.stderr, /claude exited 2: auth expired/)
})

for (const reply of ['{}', 'null']) {
  test(`the eval fails clearly when claude replies ${reply}`, t => {
    const { status, stderr } = runEval(t, `process.stdout.write('${reply}')`)
    assert.equal(status, 1)
    assert.match(stderr, /returned no structured_output\.answers/)
  })
}

test('the eval says claude is missing when it cannot be started', t => {
  const { status, stderr } = runEval(t)
  assert.equal(status, 1)
  assert.match(stderr, /spawnSync claude ENOENT/)
})
