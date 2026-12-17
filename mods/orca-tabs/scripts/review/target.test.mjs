import assert from 'node:assert/strict'
import test from 'node:test'

import { opensInBackground, targetOf } from './target.mjs'

const argv = (...args) => ['node', 'start.mjs', ...args]

test('no target means the pull request of this branch', () => {
  assert.deepEqual(targetOf(argv()), { ok: true, target: null })
  assert.deepEqual(targetOf(argv('--target=')), { ok: true, target: null })
})

test('the target is read as data, as typed', () => {
  for (const [text, target] of [
    ['\n  2097\n', '2097'],
    ['https://github.com/a/b/pull/1?tab=files&x=$(id)', 'https://github.com/a/b/pull/1?tab=files&x=$(id)']
  ]) {
    assert.deepEqual(targetOf(argv(`--target=${text}`)), { ok: true, target })
  }
})

test('a target that is not a pull request url or number is refused before any command sees it', () => {
  for (const text of ['-a', '--web', 'fix-login', 'http://github.com/a/b/pull/1', '27abc']) {
    assert.deepEqual(targetOf(argv(`--target=${text}`)), { ok: false, message: `${text} is not a pull request url or number` })
  }
})

test('two targets are refused', () => {
  assert.deepEqual(targetOf(argv('--target=2097 2098')), { ok: false, message: 'pass one pull request, a url or a number' })
})

test('a bare argument says why in one line', () => {
  const bare = targetOf(argv('2097'))
  assert.equal(bare.ok, false)
  assert.match(bare.message, /^usage: start\.mjs \[--target=<pr url or number>\] \[--background\]: /)
})

test('--background is read apart from the target', () => {
  assert.deepEqual(targetOf(argv('--background', '--target=2097')), { ok: true, target: '2097' })
  assert.equal(opensInBackground(argv('--background', '--target=2097')), true)
  assert.equal(opensInBackground(argv('--target=2097')), false)
})
