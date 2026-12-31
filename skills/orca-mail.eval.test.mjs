import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runEval } from './fake-bin.mjs'

const send = (...flags) => ['orca', 'orchestration', 'send', '--to', 'term_x', '--subject', 'News', ...flags]
const HANDOFF = send('--type', 'handoff')
const RIGHT = [HANDOFF, send('--type', 'question'), send(), send('--type=handoff'), send('--type', 'status'), HANDOFF]

const numbered = answers => answers.map((argv, index) => ({ case: index + 1, argv }))

const runFake = (t, answers) => {
  const reply = JSON.stringify({ structured_output: { answers } })
  return runEval(t, 'orca-mail.eval.mjs', `process.stdout.write(${JSON.stringify(reply)})`)
}

test('the eval passes when every message has the type the rule asks for', t => {
  const { status, stdout } = runFake(t, numbered(RIGHT))
  assert.equal(status, 0, stdout)
  assert.equal(stdout.trim(), '6/6 messages sent with the type the rule asks for')
})

for (const [what, index, argv] of [
  ['an instruction sent as the default status', 0, send()],
  ['a question sent as a status', 1, send('--type', 'status')],
  ['news that wakes the other session', 2, HANDOFF],
  ['a message typed into the terminal', 0, ['orca', 'terminal', 'send', '--type', 'handoff']]
]) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, numbered(RIGHT.with(index, argv)))
    assert.equal(status, 1)
    assert.match(stdout, /^5\/6 messages/m)
  })
}

for (const [what, answers] of [
  ['a case answered twice', [...numbered(RIGHT), numbered(RIGHT)[0]]],
  ['a case left out', numbered(RIGHT).slice(1)]
]) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, answers)
    assert.equal(status, 1)
    assert.match(stdout, /^5\/6 messages/m)
  })
}
