import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lockSkills } from './skills-lock.mjs'
import { tempDir } from './temp-dir.mjs'

const LOCK_MODULE = pathToFileURL(join(import.meta.dirname, 'skills-lock.mjs')).href

const homeDir = t => {
  const home = tempDir('skills-lock-')
  t.after(() => rmSync(home, { recursive: true }))
  return home
}

test('the lock outlives garbage collection, though the caller drops the release', t => {
  const script = `
    const { DatabaseSync } = await import('node:sqlite')
    const { lockSkills } = await import(${JSON.stringify(LOCK_MODULE)})
    lockSkills(process.env.HOME)
    await new Promise(setImmediate)
    gc()
    const other = new DatabaseSync(process.env.HOME + '/.agents/skills.lock', { timeout: 0 })
    other.exec('BEGIN EXCLUSIVE')`
  const { status, stderr } = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, HOME: homeDir(t) }
  })
  assert.equal(status, 1)
  assert.match(stderr, /database is locked/)
})

test('a released lock can be taken again', t => {
  const home = homeDir(t)
  lockSkills(home)()
  lockSkills(home)()
})

test('a broken lock file is an error, not another install to wait for', t => {
  const home = homeDir(t)
  mkdirSync(join(home, '.agents'))
  writeFileSync(join(home, '.agents', 'skills.lock'), 'not a database'.repeat(100))
  const said = t.mock.method(console, 'error', () => {})
  assert.throws(() => lockSkills(home), /not a database/)
  assert.equal(said.mock.callCount(), 0)
})
