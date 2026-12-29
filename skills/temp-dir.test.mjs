import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { tempDir } from './temp-dir.mjs'

const ROOT = join(import.meta.dirname, '..')
const HELPER = pathToFileURL(join(import.meta.dirname, 'temp-dir.mjs')).href
const MAKERS = ['skills/temp-dir.mjs', 'skills/temp-dir.test.mjs']

const runScript = (TMPDIR, end = '') =>
  spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { chmodSync, writeFileSync } from 'node:fs'
    import { tempDir } from '${HELPER}'
    const made = ['a-', 'b-'].map(tempDir)
    for (const dir of made) writeFileSync(dir + '/file', '')
    process.stdout.write(made[0])
    ${end}
  `], { encoding: 'utf8', env: { ...process.env, TMPDIR } })

const leftIn = TMPDIR =>
  readdirSync(TMPDIR, { recursive: true }).filter(path => path.includes('/'))

const filesNaming = (pattern, ...paths) =>
  execFileSync('git', ['grep', '--no-color', '--untracked', '-lE', '-e', pattern, '--', ...paths], {
    cwd: ROOT,
    encoding: 'utf8'
  }).trim().split('\n')

test('a process removes every temp folder it made, even when it throws', () => {
  const tmp = tempDir('temp-dir-')
  for (const [end, status] of [['', 0], ['throw new Error("broken")', 1]]) {
    assert.equal(runScript(tmp, end).status, status)
    assert.deepEqual(leftIn(tmp), [])
  }
})

test('the folders of a killed process are removed by the next one', () => {
  const tmp = tempDir('temp-dir-')
  const killed = runScript(tmp, 'process.kill(process.pid, "SIGKILL")')
  assert.equal(killed.signal, 'SIGKILL')
  assert.ok(existsSync(killed.stdout))
  assert.equal(runScript(tmp).status, 0)
  assert.deepEqual(leftIn(tmp), [])
})

test('the folders of running processes are kept, whoever owns them', () => {
  const tmp = tempDir('temp-dir-')
  const owned = [process.pid, 1].map(pid => join(tmp, `dotfiles-tests-${process.getuid()}`, String(pid)))
  for (const dir of owned) mkdirSync(dir, { recursive: true })
  assert.equal(runScript(tmp).status, 0)
  assert.deepEqual(owned.filter(existsSync), owned)
})

test('a process that makes no temp folder exits quietly', () => {
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `import '${HELPER}'`], {
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: tempDir('temp-dir-') }
  })
  assert.equal(run.stderr, '')
  assert.equal(run.status, 0)
})

test('a folder that cannot be removed is reported and fails no run', t => {
  const tmp = tempDir('temp-dir-')
  const locked = runScript(tmp, 'chmodSync(made[0], 0o500)')
  t.after(() => chmodSync(locked.stdout, 0o700))
  assert.equal(locked.status, 0)
  assert.match(locked.stderr, /^temp-dir: E/)
  const next = runScript(tmp)
  assert.equal(next.status, 0)
  assert.match(next.stderr, /^temp-dir: E/)
})

test('every temp folder comes from tempDir', () => {
  assert.deepEqual(filesNaming('mkdtemp', '*.mjs', '*.cjs', '*.js', '*.ts'), MAKERS, 'use tempDir from skills/temp-dir.mjs')
})

test('a shell test that makes a temp folder removes it on exit', () => {
  const scripts = filesNaming('mktemp', 'test/*.sh')
  assert.ok(scripts.includes('test/topbar.sh'))
  const offenders = scripts.filter(file => !/^trap .+ EXIT$/m.test(readFileSync(join(ROOT, file), 'utf8')))
  assert.deepEqual(offenders, [])
})
