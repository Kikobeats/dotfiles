import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fakeBin } from './fake-bin.mjs'
import { tempDir } from './temp-dir.mjs'

const INSTALL = `
const { appendFileSync, mkdirSync, rmSync, symlinkSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { HOME, UPSTREAM } = process.env
appendFileSync(join(HOME, 'npx.log'), process.argv.slice(2).join(' ') + '\\n')
for (const [name, body] of Object.entries(JSON.parse(UPSTREAM))) {
  const dir = join(HOME, '.agents', 'skills', name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), '---\\nname: ' + name + '\\n---\\n')
  writeFileSync(join(dir, 'scripts', 'run.sh'), body)
  rmSync(join(HOME, '.claude', 'skills', name), { force: true })
  symlinkSync(dir, join(HOME, '.claude', 'skills', name))
}`

const OWN = ['loop-review', 'autonomous', 'create-local-skill', 'nodejs-performance', 'use-pnpm', 'run-skill', 'difftool', 'seo-link-building', 'weekly-summary', 'teardown']
const upstream = (changes = {}) => ({ ...Object.fromEntries(OWN.map(name => [name, 'v1'])), ...changes })

const setup = (t, npx = INSTALL) => {
  const home = tempDir('update-skills-')
  t.after(() => rmSync(home, { recursive: true }))
  const other = join(home, '.agents', 'skills', 'frontend-design')
  mkdirSync(other, { recursive: true })
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true })
  writeFileSync(join(other, 'SKILL.md'), '---\nname: frontend-design\n---\nmine')
  symlinkSync(other, join(home, '.claude', 'skills', 'frontend-design'))
  const bin = fakeBin(t, 'npx', npx)
  const update = (skills = upstream()) =>
    spawnSync(process.execPath, [resolve(import.meta.dirname, 'update.mjs')], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, UPSTREAM: JSON.stringify(skills), PATH: `${bin}:${process.env.PATH}` }
    })
  const read = (...path) => readFileSync(join(home, ...path), 'utf8')
  return { home, update, read }
}

test('names only the skills that changed', t => {
  const { update, read } = setup(t)
  assert.equal(update().status, 0)
  const same = update()
  assert.deepEqual([same.status, same.stdout, same.stderr], [0, 'Already up to date\n', ''])
  const { status, stdout } = update(upstream({ 'loop-review': 'v2', teardown: 'v2' }))
  assert.deepEqual([status, stdout], [0, 'Updated: loop-review, teardown\n'])
  assert.equal(read('.claude', 'skills', 'microlink-loop-review', 'scripts', 'run.sh'), 'v2')
})

test('installs our source alone, and removes nothing', t => {
  const { update, read } = setup(t)
  update()
  const calls = read('npx.log').trim().split('\n')
  assert.equal(calls.length, 1)
  assert.match(calls[0], /^-y skills add https:\/\/github\.com\/microlinkhq\/skills --skill loop-review /)
})

test('keeps the prefixed names, and the links of every other skill', t => {
  const { home, update, read } = setup(t)
  update()
  assert.match(read('.agents', 'skills', 'loop-review', 'SKILL.md'), /^---\nname: microlink-loop-review\n/)
  assert.match(read('.claude', 'skills', 'anthropics-frontend-design', 'SKILL.md'), /mine$/)
  assert.throws(() => readlinkSync(join(home, '.claude', 'skills', 'loop-review')), { code: 'ENOENT' })
})

test('a failed install fails the command and says why', t => {
  const { update } = setup(t, "console.error('no network'); process.exit(1)")
  const { status, stdout, stderr } = update()
  assert.equal(status, 1)
  assert.equal(stdout, '')
  assert.match(stderr, /^install failed: no network$/m)
  assert.match(stderr, /^not installed: loop-review$/m)
  assert.doesNotMatch(stderr, /not installed: seo-coach/)
})

test('a skill that our source no longer has is reported', t => {
  const { teardown, ...rest } = upstream()
  const { status, stderr } = setup(t).update(rest)
  assert.equal(status, 1)
  assert.equal(stderr, 'not installed: teardown\n')
})
