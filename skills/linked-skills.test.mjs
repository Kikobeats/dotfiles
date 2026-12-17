import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { copySkill, installLinkedSkills, linkSkill, SKILLS, unlinkRetired } from './linked-skills.mjs'

test('the retired /review link is removed, and a real directory by that name is kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'linked-skills-'))
  symlinkSync(join(import.meta.dirname, 'review'), join(dir, 'review'))
  assert.equal(await unlinkRetired('review', dir), join(dir, 'review'))
  assert.equal(existsSync(join(dir, 'review')), false)
  assert.equal(await unlinkRetired('review', dir), null)
  mkdirSync(join(dir, 'review'))
  assert.equal(await unlinkRetired('review', dir), null)
  assert.equal(lstatSync(join(dir, 'review')).isDirectory(), true)
  rmSync(dir, { recursive: true })
})

test('a cursor skill with no claude equivalent stays linked', () => {
  const autopilot = SKILLS.find(skill => skill.name === 'autopilot')
  assert.equal(autopilot.source, join(homedir(), '.cursor', 'skills-cursor', 'autopilot'))
  assert.equal(autopilot.copyFrom, undefined)
  assert.deepEqual(autopilot.dirs, [join(homedir(), '.claude', 'skills')])
  for (const skill of SKILLS) {
    assert.ok(Array.isArray(skill.dirs) && skill.dirs.length > 0, skill.name)
  }
})

test('a missing skill is skipped, a directory is backed up, and a symlink is replaced', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'linked-skills-'))
  const source = join(dir, 'source')
  mkdirSync(source)
  assert.equal(await linkSkill({ name: 'review', source: join(dir, 'missing') }, dir), null)
  mkdirSync(join(dir, 'review'))
  const backed = await linkSkill({ name: 'review', source }, dir)
  assert.equal(backed.backedUp, true)
  assert.equal(lstatSync(join(dir, 'review.bak')).isDirectory(), true)
  assert.equal(readlinkSync(join(dir, 'review')), source)
  symlinkSync(source, join(dir, 'other'))
  const replaced = await linkSkill({ name: 'other', source }, dir)
  assert.equal(replaced.backedUp, false)
  assert.equal(readlinkSync(join(dir, 'other')), source)
  rmSync(dir, { recursive: true })
})

test('the review angles live in a skill that ships from this repo, not in the always-loaded rule', () => {
  const skill = SKILLS.find(skill => skill.name === 'review-angles')
  const body = readFileSync(join(skill.copyFrom, 'SKILL.md'), 'utf8')
  const rule = readFileSync(join(import.meta.dirname, 'rules', 'pr-review.md'), 'utf8')
  const angles = [...body.matchAll(/^## Angle \d+: ([A-Z]+)$/gm)].map(match => match[1])
  assert.deepEqual(angles, ['SECURITY', 'PERFORMANCE', 'TESTS', 'ARCHITECTURE'])
  for (const angle of angles) {
    assert.doesNotMatch(rule, new RegExp(`^## Angle \\d+: ${angle}$`, 'm'))
  }
  assert.match(body, /^name: review-angles$/m)
  assert.match(rule, /`review-angles` skill/)
})

test('the review skill is copied out of the checkout and linked for both Claude and Codex', async () => {
  const skill = SKILLS.find(skill => skill.name === 'review-angles')
  assert.equal(skill.source, join(homedir(), '.config', 'claude-md', 'skills', 'review-angles'))
  assert.deepEqual(skill.dirs, [join(homedir(), '.claude', 'skills'), join(homedir(), '.agents', 'skills')])
  const dir = mkdtempSync(join(tmpdir(), 'linked-skills-'))
  const copyFrom = join(dir, 'checkout')
  mkdirSync(copyFrom)
  writeFileSync(join(copyFrom, 'SKILL.md'), 'angles')
  const source = join(dir, 'installed')
  await copySkill({ source, copyFrom })
  rmSync(copyFrom, { recursive: true })
  assert.equal(readFileSync(join(source, 'SKILL.md'), 'utf8'), 'angles')
  rmSync(dir, { recursive: true })
})

test('a skill that is not copied from this repo is left where it already is', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'linked-skills-'))
  const source = join(dir, 'installed')
  mkdirSync(source)
  writeFileSync(join(source, 'SKILL.md'), 'keep')
  await copySkill({ source })
  assert.equal(readFileSync(join(source, 'SKILL.md'), 'utf8'), 'keep')
  rmSync(dir, { recursive: true })
})

test('a copied skill is linked into every directory it names', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'linked-skills-'))
  const copyFrom = join(dir, 'checkout')
  mkdirSync(copyFrom)
  writeFileSync(join(copyFrom, 'SKILL.md'), 'angles')
  const source = join(dir, 'installed')
  const claude = join(dir, 'claude')
  const agents = join(dir, 'agents')
  await installLinkedSkills({
    claudeDir: claude,
    skills: [{ name: 'review-angles', source, copyFrom, dirs: [claude, agents] }],
    task: (title, fn) => fn({ setOutput () {} })
  })
  rmSync(copyFrom, { recursive: true })
  for (const dest of [claude, agents]) {
    assert.equal(readlinkSync(join(dest, 'review-angles')), source)
  }
  assert.equal(readFileSync(join(source, 'SKILL.md'), 'utf8'), 'angles')
  rmSync(dir, { recursive: true })
})
