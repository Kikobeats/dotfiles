import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const EXPECTED = ['none', 'write', 'write', 'write', 'write', 'none', 'none', 'none', 'none', 'none', 'write', 'write']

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

test('the eval passes when every moment matches the rule', t => {
  const answers = EXPECTED.map((action, index) => ({ case: index + 1, action }))
  const reply = JSON.stringify({ structured_output: { answers } })
  const { status, stdout } = runEval(t, `process.stdout.write(${JSON.stringify(reply)})`)
  assert.equal(status, 0)
  assert.equal(stdout.trim(), `${EXPECTED.length}/${EXPECTED.length} moments handled as the rule says`)
})

test('the eval fails and counts only the moments whose action matches', t => {
  const answers = EXPECTED.map((_, index) => ({ case: index + 1, action: 'none' }))
  const reply = JSON.stringify({ structured_output: { answers } })
  const { status, stdout } = runEval(t, `process.stdout.write(${JSON.stringify(reply)})`)
  assert.equal(status, 1)
  assert.match(stdout, /^6\/12 moments handled as the rule says$/m)
})

test('the eval fails a case answered twice or left out', t => {
  const answers = [
    { case: 1, action: 'none' },
    { case: 1, action: 'none' }
  ]
  const reply = JSON.stringify({ structured_output: { answers } })
  const { status, stdout } = runEval(t, `process.stdout.write(${JSON.stringify(reply)})`)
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

test('the eval fails clearly when claude returns no structured answers', t => {
  const { status, stderr } = runEval(t, "process.stdout.write('{}')")
  assert.equal(status, 1)
  assert.match(stderr, /returned no structured_output\.answers/)
})

test('the eval says claude is missing when it cannot be started', t => {
  const { status, stderr } = runEval(t)
  assert.equal(status, 1)
  assert.match(stderr, /spawnSync claude ENOENT/)
})
