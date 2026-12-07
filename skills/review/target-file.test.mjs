import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { targetFileOf } from './target-file.mjs'

const argv = (...args) => ['node', 'start.mjs', ...args]

const withTargetFile = (t, text) => {
  const dir = mkdtempSync(join(tmpdir(), 'target-file-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const file = join(dir, 'target.txt')
  writeFileSync(file, text)
  return file
}

test('no target file means no target', () => {
  assert.deepEqual(targetFileOf(argv()), { ok: true, target: null })
})

test('the file holds one target, read as data and removed after reading', t => {
  for (const [text, target] of [
    ['', null],
    ['\n  2097\n', '2097'],
    ['https://github.com/a/b/pull/1?tab=files&x=$(id)', 'https://github.com/a/b/pull/1?tab=files&x=$(id)'],
  ]) {
    const file = withTargetFile(t, text)
    assert.deepEqual(targetFileOf(argv('--target-file', file)), { ok: true, target })
    assert.equal(existsSync(file), false, text)
  }
})

test('a target that is not a pull request url or number is refused before any command sees it', t => {
  for (const text of ['-a', '--web', 'fix-login', 'http://github.com/a/b/pull/1', '27abc']) {
    const file = withTargetFile(t, text)
    assert.deepEqual(targetFileOf(argv('--target-file', file)), { ok: false, message: `${text} is not a pull request url or number` })
  }
})

test('two targets are refused, and the file is still removed', t => {
  const file = withTargetFile(t, '2097 2098')
  assert.deepEqual(targetFileOf(argv('--target-file', file)), { ok: false, message: 'pass one pull request, a url or a number' })
  assert.equal(existsSync(file), false)
})

test('an unreadable file or a bare argument says why in one line', t => {
  const dir = withTargetFile(t, '').replace(/\/target\.txt$/, '')
  const missing = targetFileOf(argv('--target-file', join(dir, 'missing.txt')))
  assert.equal(missing.ok, false)
  assert.match(missing.message, /^cannot read the target file: ENOENT/)
  const directory = targetFileOf(argv('--target-file', dir))
  assert.equal(directory.ok, false)
  assert.match(directory.message, /^cannot read the target file: EISDIR/)
  assert.ok(existsSync(dir), 'a directory is never removed')
  assert.deepEqual(targetFileOf(argv('--target-file=')), { ok: false, message: 'usage: start.mjs [--target-file <path>]: the path is empty' })
  const bare = targetFileOf(argv('2097'))
  assert.equal(bare.ok, false)
  assert.match(bare.message, /^usage: start\.mjs \[--target-file <path>\]: /)
})
