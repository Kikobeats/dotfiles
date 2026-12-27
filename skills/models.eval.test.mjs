import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runEval } from './fake-bin.mjs'

const runFake = (t, claude) => runEval(t, 'models.eval.mjs', claude)

test('the eval fails and counts only the cases whose model and effort both match', t => {
  const answers = Array.from({ length: 100 }, (_, index) => ({ case: index + 1, model: 'none', effort: 'none' }))
  const reply = JSON.stringify({ structured_output: { answers } })
  const { status, stdout } = runFake(t, `process.stdout.write(${JSON.stringify(reply)})`)
  assert.equal(status, 1)
  assert.match(stdout, /^4\/\d+ cases/m)
})

test('the eval fails a case answered twice, even when both answers match', t => {
  const once = Array.from({ length: 100 }, (_, index) => ({ case: index + 1, model: 'none', effort: 'none' }))
  const reply = JSON.stringify({ structured_output: { answers: [...once, ...once] } })
  const { status, stdout } = runFake(t, `process.stdout.write(${JSON.stringify(reply)})`)
  assert.equal(status, 1)
  assert.match(stdout, /^0\/\d+ cases/m)
})

test('the eval reports what claude said when it exits with an error', t => {
  const { status, stderr } = runFake(t, "process.stderr.write('usage limit reached'); process.exit(2)")
  assert.equal(status, 1)
  assert.match(stderr, /claude exited 2: usage limit reached/)
})

test('the eval says claude is missing when it cannot be started', t => {
  const { status, stderr } = runFake(t)
  assert.equal(status, 1)
  assert.match(stderr, /spawnSync claude ENOENT/)
})
