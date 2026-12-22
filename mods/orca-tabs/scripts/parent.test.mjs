import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { recordParent } from './parent.mjs'

const homeOf = t => {
  const dir = mkdtempSync(join(tmpdir(), 'parent-'))
  t.after(() => rmSync(dir, { recursive: true }))
  return dir
}

const silenced = t => t.mock.method(console, 'error', () => {})

test('the parent is kept under the Claude folder of the home', t => {
  const HOME = homeOf(t)
  recordParent('term_child', { HOME, ORCA_TERMINAL_HANDLE: 'term_parent' })
  assert.equal(readFileSync(join(HOME, '.claude', 'tabs', 'term_child'), 'utf8'), 'term_parent')
})

test('CLAUDE_CONFIG_DIR wins over the home', t => {
  const HOME = homeOf(t)
  recordParent('term_child', { HOME, CLAUDE_CONFIG_DIR: join(HOME, 'config'), ORCA_TERMINAL_HANDLE: 'term_parent' })
  assert.equal(readFileSync(join(HOME, 'config', 'tabs', 'term_child'), 'utf8'), 'term_parent')
  assert.equal(existsSync(join(HOME, '.claude')), false)
})

test('nothing is written without a child or outside Orca', t => {
  const HOME = homeOf(t)
  const logged = silenced(t)
  recordParent(undefined, { HOME, ORCA_TERMINAL_HANDLE: 'term_parent' })
  recordParent('term_child', { HOME })
  assert.equal(existsSync(join(HOME, '.claude')), false)
  assert.equal(logged.mock.callCount(), 0)
})

test('a folder that cannot be written is reported and does not throw', t => {
  const HOME = homeOf(t)
  const logged = silenced(t)
  writeFileSync(join(HOME, '.claude'), '')
  recordParent('term_child', { HOME, ORCA_TERMINAL_HANDLE: 'term_parent' })
  assert.match(logged.mock.calls[0].arguments[0], /could not record the parent of term_child/)
})

test('the home of the process is used when the environment names none', t => {
  const home = homeOf(t)
  const before = process.env.HOME
  t.after(() => (process.env.HOME = before))
  process.env.HOME = home
  recordParent('term_child', { ORCA_TERMINAL_HANDLE: 'term_parent' })
  assert.equal(readFileSync(join(home, '.claude', 'tabs', 'term_child'), 'utf8'), 'term_parent')
})
