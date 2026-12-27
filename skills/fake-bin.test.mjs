import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fakeBin, runEval } from './fake-bin.mjs'

const PIPE_OVERFLOWING_BYTES = 1_000_000

test('an eval can always finish sending its prompt to the fake claude', t => {
  const script = join(fakeBin(t, 'sender'), 'send.mjs')
  writeFileSync(
    script,
    `import { spawnSync } from 'node:child_process'
const { error } = spawnSync('claude', { input: 'x'.repeat(${PIPE_OVERFLOWING_BYTES}) })
process.stdout.write(error?.code ?? 'sent')`
  )

  assert.equal(runEval(t, script, "process.stdout.write('{}')").stdout, 'sent')
})
