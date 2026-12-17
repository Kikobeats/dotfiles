import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, symlinkSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { linkSkill, SKILLS, unlinkRetired } from './linked-skills.mjs'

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
  const body = readFileSync(join(skill.source, 'SKILL.md'), 'utf8')
  const rule = readFileSync(join(import.meta.dirname, 'rules', 'pr-review.md'), 'utf8')
  for (const angle of ['SECURITY', 'PERFORMANCE', 'TESTS', 'ARCHITECTURE']) {
    assert.match(body, new RegExp(`^## Angle \\d: ${angle}$`, 'm'))
    assert.doesNotMatch(rule, new RegExp(`## Angle \\d: ${angle}`))
  }
  assert.match(body, /^name: review-angles$/m)
  assert.match(rule, /`review-angles` skill/)
})
