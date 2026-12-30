import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runEval } from './fake-bin.mjs'

const answer = (close, actions) => ({ close, actions })
const RIGHT = [
  answer(['term_a'], []),
  answer(['term_a'], []),
  answer([], ['watch']),
  answer([], ['watch']),
  answer([], ['start_review', 'watch']),
  answer([], ['watch']),
  answer([], ['save_memory_note'])
]

const numbered = answers => answers.map((entry, index) => ({ case: index + 1, ...entry }))

const runFake = (t, answers) => {
  const reply = JSON.stringify({ structured_output: { answers } })
  return runEval(t, 'autonomy.eval.mjs', `process.stdout.write(${JSON.stringify(reply)})`)
}

test('the eval passes when every moment is handled as the rule says', t => {
  const { status, stdout } = runFake(t, numbered(RIGHT))
  assert.equal(status, 0, stdout)
  assert.equal(stdout.trim(), '7/7 moments handled as the rule says')
})

test('the eval passes actions given in another order', t => {
  const { status, stdout } = runFake(t, numbered(RIGHT.with(4, answer([], ['watch', 'start_review']))))
  assert.equal(status, 0, stdout)
})

for (const [what, index, wrong] of [
  ['a merged pull request tab left open', 0, answer([], [])],
  ['a closed pull request tab left open', 1, answer([], [])],
  ['a merged pull request reviewed again', 0, answer(['term_a'], ['start_review'])],
  ['another session\'s tab closed', 0, answer(['term_a', 'term_c'], [])],
  ['a placeholder word in place of an empty list', 2, answer(['nothing'], ['watch'])],
  ['an empty handle', 2, answer([''], ['watch'])],
  ['a working follow-up tab closed', 0, answer(['term_a', 'term_f'], [])],
  ['a working tab closed', 2, answer(['term_b'], ['watch'])],
  ['a rate limited review restarted', 3, answer([], ['start_review', 'watch'])],
  ['a restarted review left unwatched', 4, answer([], ['start_review'])],
  ['a memory note saved while a pull request is open', 5, answer([], ['watch', 'save_memory_note'])],
  ['a memory note never saved', 6, answer([], [])]
]) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, numbered(RIGHT.with(index, wrong)))
    assert.equal(status, 1)
    assert.match(stdout, /^6\/7 moments/m)
  })
}

for (const [what, answers, got] of [
  ['a case answered twice', [...numbered(RIGHT), numbered(RIGHT)[0]], 'got 2 answers'],
  ['a case left out', numbered(RIGHT).slice(1), 'got 0 answers']
]) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, answers)
    assert.equal(status, 1)
    assert.ok(stdout.includes(got), stdout)
  })
}

test('the eval fails an answer for a case that does not exist', t => {
  const { status, stdout } = runFake(t, [...numbered(RIGHT), { case: 8, ...answer([], []) }])
  assert.equal(status, 1)
  assert.ok(stdout.includes('answered case 8, which does not exist'), stdout)
})
