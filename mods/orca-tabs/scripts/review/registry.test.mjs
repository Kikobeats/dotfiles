import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { CLAIM_GRACE_MS, claimReview, recordHandle, releaseClaim } from './registry.mjs'

const URL = 'https://github.com/microlinkhq/skills/pull/70'

const registry = t => {
  const dir = mkdtempSync(join(tmpdir(), 'review-registry-'))
  t.after(() => rmSync(dir, { recursive: true }))
  return dir
}

test('a second claim on the same pull request is refused while its tab is alive', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, isAlive: () => true })
  assert.equal(first.ok, true)
  recordHandle({ ...first, url: URL, handle: 'term_a' })
  assert.deepEqual(claimReview({ dir, url: URL, isAlive: handle => handle === 'term_a' }), { ok: false, handle: 'term_a' })
})

test('a claim whose tab was closed is taken over', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, isAlive: () => true })
  recordHandle({ ...first, url: URL, handle: 'term_gone' })
  assert.equal(claimReview({ dir, url: URL, isAlive: () => false }).ok, true)
})

test('a claim still launching blocks for the grace period, then goes stale', t => {
  const dir = registry(t)
  assert.equal(claimReview({ dir, url: URL, now: 0, isAlive: () => assert.fail('no handle yet') }).ok, true)
  assert.deepEqual(claimReview({ dir, url: URL, now: CLAIM_GRACE_MS - 1, isAlive: () => true }), { ok: false, handle: null })
  assert.equal(claimReview({ dir, url: URL, now: CLAIM_GRACE_MS, isAlive: () => true }).ok, true)
})

test('an unreadable claim is taken over', t => {
  const dir = registry(t)
  const path = join(dir, `${encodeURIComponent(URL)}.json`)
  writeFileSync(path, '{')
  const taken = claimReview({ dir, url: URL, now: 5, isAlive: () => true })
  assert.equal(taken.ok, true)
  assert.equal(readFileSync(taken.path, 'utf8'), JSON.stringify({ url: URL, at: 5 }))
})

test('a released claim frees the pull request, and other pull requests are independent', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, isAlive: () => true })
  assert.equal(claimReview({ dir, url: `${URL}1`, isAlive: () => true }).ok, true)
  releaseClaim(first)
  assert.equal(claimReview({ dir, url: URL, isAlive: () => true }).ok, true)
})
