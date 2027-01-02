import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fakeBin } from './fake-bin.mjs'
import { lockSkills } from './skills-lock.mjs'
import { tempDir } from './temp-dir.mjs'

const INSTALL = `
const { appendFileSync, chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { HOME, UPSTREAM } = process.env
appendFileSync(join(HOME, 'npx.log'), process.argv.slice(2).join(' ') + '\\n')
const requested = process.argv.filter((_, index) => process.argv[index - 1] === '--skill')
const matched = Object.entries(JSON.parse(UPSTREAM)).filter(([name]) => requested.includes(name))
if (matched.length === 0) process.exit(1)
for (const [name, body] of matched) {
  const dir = join(HOME, '.agents', 'skills', name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), process.env.UNNAMEABLE === name ? 'no frontmatter' : '---\\nname: ' + name + '\\n---\\n')
  writeFileSync(join(dir, 'scripts', 'run.sh'), body)
  if (process.env.EXECUTABLE === name) chmodSync(join(dir, 'scripts', 'run.sh'), 0o755)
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
  const envFor = (skills, extra) => ({ ...process.env, ...extra, HOME: home, UPSTREAM: JSON.stringify(skills), PATH: `${bin}:${process.env.PATH}` })
  const script = name => [resolve(import.meta.dirname, name)]
  const update = (skills = upstream(), extra) =>
    spawnSync(process.execPath, script('update.mjs'), { encoding: 'utf8', env: envFor(skills, extra) })
  const start = name => {
    const child = spawn(process.execPath, script(name), { env: { ...envFor(upstream()), PATH: bin }, detached: true, stdio: ['ignore', 'ignore', 'pipe'] })
    const stop = () => child.exitCode === null && child.signalCode === null && process.kill(-child.pid, 'SIGKILL')
    t.after(stop)
    return { child, stop }
  }
  const read = (...path) => readFileSync(join(home, ...path), 'utf8')
  return { home, update, start, read }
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

test('a skill that our source never provided is reported', t => {
  const { teardown, ...rest } = upstream()
  const { status, stderr } = setup(t).update(rest)
  assert.equal(status, 1)
  assert.equal(stderr, 'not installed: teardown\n')
})

test('a skill our source dropped is reported, though its old copy stays', t => {
  const { teardown, ...rest } = upstream()
  const { update, read } = setup(t)
  update()
  const { status, stdout, stderr } = update(rest)
  assert.deepEqual([status, stdout, stderr], [1, '', 'not installed: teardown\n'])
  assert.equal(read('.claude', 'skills', 'microlink-teardown', 'scripts', 'run.sh'), 'v1')
})

test('a script that only became executable is a change', t => {
  const { update } = setup(t)
  update()
  assert.equal(update(upstream(), { EXECUTABLE: 'difftool' }).stdout, 'Updated: difftool\n')
})

test('the installer error is shown without its spinner, next to any warning', t => {
  const npx = `process.stdout.write('\\u001b[?25l◒ Cloning\\u001b[1G\\u001b[J◐ Cloning\\u001b[1G\\u001b[J\\u001b[31m■\\u001b[39m  Repository not found\\n')
process.stderr.write('npm warn old\\n')
process.exit(1)`
  const { stderr } = setup(t, npx).update()
  assert.match(stderr, /^install failed: npm warn old\n■  Repository not found\n/)
})

for (const name of ['update.mjs', 'index.mjs']) {
  test(`${name} waits while another skills install runs`, async t => {
    const { home, start } = setup(t)
    const release = lockSkills(home)
    const { child, stop } = start(name)
    const exited = once(child, 'exit')
    const [said] = await Promise.race([once(child.stderr, 'data'), exited])
    assert.match(String(said), /^Waiting for another skills install/)
    child.stderr.resume()
    assert.equal(existsSync(join(home, 'npx.log')), false)
    assert.equal(existsSync(join(home, '.claude', 'CLAUDE.md')), false)
    if (name === 'index.mjs') stop()
    release()
    const [status, signal] = await exited
    assert.deepEqual([status, signal], name === 'index.mjs' ? [null, 'SIGKILL'] : [0, null])
  })
}

test('only a taken path of our own skills fails the update', t => {
  const { home, update } = setup(t)
  const take = name => mkdirSync(join(home, '.claude', 'skills', name))
  take('anthropics-frontend-design')
  assert.equal(update().status, 0)
  rmSync(join(home, '.claude', 'skills', 'microlink-teardown'))
  take('microlink-teardown')
  const { status, stderr } = update()
  assert.equal(status, 1)
  assert.equal(stderr, `path in use, not linked: ${join(home, '.claude', 'skills', 'microlink-teardown')}\n`)
})

test('only one of our own skills without a name to rewrite fails the update', t => {
  const { home, update } = setup(t)
  writeFileSync(join(home, '.agents', 'skills', 'frontend-design', 'SKILL.md'), 'no frontmatter')
  assert.equal(update().status, 0)
  const { status, stderr } = update(upstream(), { UNNAMEABLE: 'difftool' })
  assert.deepEqual([status, stderr], [1, 'name in SKILL.md not updated: difftool\n'])
})

test('an installer that could not be run to the end says why', t => {
  const { stderr } = setup(t, "process.stdout.write('x'.repeat(17 * 1024 * 1024))").update()
  assert.match(stderr, /^install failed: .*ENOBUFS$/m)
})
