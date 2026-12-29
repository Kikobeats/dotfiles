import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, globSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { tempDir } from './temp-dir.mjs'

const ROOT = join(import.meta.dirname, '..')
const HELPER = pathToFileURL(join(import.meta.dirname, 'temp-dir.mjs')).href

const runScript = (TMPDIR, end) =>
  spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { writeFileSync } from 'node:fs'
    import { tempDir } from '${HELPER}'
    for (const name of ['a-', 'b-']) writeFileSync(tempDir(name) + '/file', '')
    ${end}
  `], { encoding: 'utf8', env: { ...process.env, TMPDIR } })

test('a process removes every temp folder it made, even when it throws', () => {
  const root = tempDir('temp-dir-')
  for (const [end, status] of [['', 0], ['throw new Error("broken")', 1]]) {
    assert.equal(runScript(root, end).status, status)
    assert.deepEqual(readdirSync(root), [])
  }
  assert.ok(existsSync(root))
})

test('a test file that makes its own temp folder also removes it', () => {
  const files = globSync('**/*.{test,spec}.mjs', { cwd: ROOT, exclude: path => path.includes('node_modules') })
  assert.ok(files.includes(join('skills', 'temp-dir.test.mjs')))
  const leaking = files.filter(file => {
    const source = readFileSync(join(ROOT, file), 'utf8')
    return /\bmkdtemp(Sync)?\(/.test(source) && !/\brm(Sync)?\(/.test(source)
  })
  assert.deepEqual(leaking, [], 'use tempDir from skills/temp-dir.mjs')
})
