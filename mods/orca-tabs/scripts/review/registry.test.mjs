import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'

import { CLAIM_GRACE_MS, claimHasHandle, claimReview, recordedOrStartingClaims, recordHandle, releaseClaim, releaseTab, retiredPath } from './registry.mjs'

const URL = 'https://github.com/microlinkhq/skills/pull/70'
const LONG_URL = `https://gitlab.com/${'group/'.repeat(40)}app/-/merge_requests/1`

const registry = t => {
  const dir = mkdtempSync(join(tmpdir(), 'review-registry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const takeOver = (dir, url, now) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [
    '--input-type=module',
    '-e',
    `import { claimReview } from ${JSON.stringify(new globalThis.URL('./registry.mjs', import.meta.url).href)}
     const result = claimReview({ dir: ${JSON.stringify(dir)}, url: ${JSON.stringify(url)}, now: ${now}, isAlive: () => false })
     process.stdout.write(result.ok ? 'ok' : 'no')`
  ])
  const out = []
  const err = []
  child.stdout.on('data', chunk => out.push(chunk))
  child.stderr.on('data', chunk => err.push(chunk))
  child.on('error', reject)
  child.on('exit', code => {
    if (code !== 0) reject(new Error(Buffer.concat(err).toString() || `exit ${code}`))
    else resolve(Buffer.concat(out).toString())
  })
})

test('a second claim on the same pull request is refused while its tab is alive', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, isAlive: () => true })
  assert.equal(first.ok, true)
  assert.equal(recordHandle({ ...first, url: URL, handle: 'term_a' }), true)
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

test('a claim that is not readable json is taken over', t => {
  const dir = registry(t)
  for (const body of ['{', '', 'null', '[]', '0', '"x"']) {
    const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
    writeFileSync(first.path, body)
    const taken = claimReview({ dir, url: URL, now: 5, isAlive: () => true })
    assert.equal(taken.ok, true, JSON.stringify(body))
    assert.equal(readFileSync(taken.path, 'utf8'), JSON.stringify({ url: URL, at: 5, token: taken.token }))
    rmSync(taken.path)
  }
})

test('whitespace or a byte-order mark does not hide a live claim', t => {
  const dir = registry(t)
  for (const wrap of [
    text => ` ${text}`,
    text => `\uFEFF${text}`,
    text => `\uFEFF\uFEFF${text}`,
    text => ` \uFEFF${text}`,
    text => `\t\uFEFF${text}`,
    text => `\n\uFEFF${text}`,
    text => `\r\uFEFF${text}`,
    text => `\uFEFF ${text}`
  ]) {
    const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
    recordHandle({ ...first, url: URL, handle: 'term_a', now: 1 })
    writeFileSync(first.path, wrap(readFileSync(first.path, 'utf8')))
    assert.deepEqual(claimReview({ dir, url: URL, now: 2, isAlive: () => true }), { ok: false, handle: 'term_a' })
    rmSync(first.path, { force: true })
  }
})

test('a claim replaced while its tab is checked is left in place', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  recordHandle({ ...first, url: URL, handle: 'term_old', now: 1 })
  const replacement = JSON.stringify({ url: URL, at: 50, handle: 'term_new' })
  const again = claimReview({
    dir,
    url: URL,
    now: 60,
    isAlive: () => {
      writeFileSync(first.path, replacement)
      return false
    }
  })
  assert.equal(again.ok, false)
  assert.equal(readFileSync(first.path, 'utf8'), replacement)
})

test('a claim deleted while its tab is checked is taken', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  recordHandle({ ...first, url: URL, handle: 'term_old', now: 1 })
  const taken = claimReview({
    dir,
    url: URL,
    now: 2,
    isAlive: () => {
      rmSync(first.path, { force: true })
      return false
    }
  })
  assert.equal(taken.ok, true)
})

test('a fresh lock keeps a stale claim', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  const before = readFileSync(first.path)
  mkdirSync(`${first.path}.lock`)
  const again = claimReview({ dir, url: URL, now: CLAIM_GRACE_MS, isAlive: () => false })
  assert.deepEqual(again, { ok: false, handle: null })
  assert.deepEqual(readFileSync(first.path), before)
})

test('a stale lock does not block a takeover', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  const lock = `${first.path}.lock`
  mkdirSync(lock)
  utimesSync(lock, new Date(0), new Date(0))
  assert.equal(claimReview({ dir, url: URL, now: CLAIM_GRACE_MS, isAlive: () => false }).ok, true)
  assert.equal(readdirSync(dir).some(name => name.endsWith('.lock') || name.includes('.old')), false)
})

test('a long merge request url still claims', t => {
  const dir = registry(t)
  const claimed = claimReview({ dir, url: LONG_URL, isAlive: () => true })
  assert.equal(claimed.ok, true)
  assert.ok(Buffer.byteLength(basename(claimed.path)) <= 255)
  assert.equal(claimReview({ dir, url: LONG_URL, isAlive: () => true }).ok, false)
})

test('recordHandle does not invent a claim, replace another url, or replace a tab', t => {
  const dir = registry(t)
  const missing = join(dir, 'missing.json')
  recordHandle({ path: missing, url: URL, handle: 'term_x', now: 1 })
  assert.equal(existsSync(missing), false)

  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  recordHandle({ path: first.path, url: `${URL}-other`, token: first.token, handle: 'term_other', now: 1 })
  assert.equal(readFileSync(first.path, 'utf8'), JSON.stringify({ url: URL, at: 0, token: first.token }))
  recordHandle({ path: first.path, url: URL, token: first.token, handle: 'term_a', now: 2 })
  recordHandle({ path: first.path, url: URL, token: first.token, handle: 'term_b', now: 3 })
  assert.equal(readFileSync(first.path, 'utf8'), JSON.stringify({ url: URL, at: 2, token: first.token, handle: 'term_a' }))
})

test('another token cannot record or release the claim', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  const before = readFileSync(first.path)
  assert.equal(recordHandle({ path: first.path, url: URL, handle: 'term_a', now: 1 }), false)
  assert.equal(recordHandle({ path: first.path, url: URL, handle: 'term_a', token: 'other', now: 1 }), false)
  assert.equal(releaseClaim({ path: first.path }), false)
  assert.equal(releaseClaim({ path: first.path, token: 'other' }), false)
  assert.deepEqual(readFileSync(first.path), before)
})

test('the token from a replaced claim cannot record or release the new one', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  const taken = claimReview({ dir, url: URL, now: CLAIM_GRACE_MS, isAlive: () => false })
  const before = readFileSync(taken.path)
  assert.notEqual(first.token, taken.token)
  recordHandle({ path: taken.path, url: URL, token: first.token, handle: 'term_old', now: 1 })
  releaseClaim({ path: taken.path, token: first.token })
  assert.deepEqual(readFileSync(taken.path), before)
})

test('a published handle is this launch only when the token and the handle match', t => {
  const dir = registry(t)
  const path = join(dir, 'claim.json')
  const body = JSON.stringify({ url: URL, token: 'abc', handle: 'term_1' })
  writeFileSync(path, ` \uFEFF${body}`)
  assert.equal(claimHasHandle(path, { token: 'abc', handle: 'term_1' }), true)
  assert.equal(claimHasHandle(path, { token: 'other', handle: 'term_1' }), false)
  assert.equal(claimHasHandle(path, { token: 'abc', handle: 'term_2' }), false)
  writeFileSync(path, JSON.stringify({ url: URL, token: 'abc' }))
  assert.equal(claimHasHandle(path, { token: 'abc', handle: 'term_1' }), false)
  assert.equal(claimHasHandle(path, { token: 'abc' }), false)
  writeFileSync(path, JSON.stringify({ url: URL, handle: 'term_1' }))
  assert.equal(claimHasHandle(path, { handle: 'term_1' }), false)
  assert.equal(claimHasHandle(join(dir, 'missing.json'), { token: 'abc', handle: 'term_1' }), false)
  assert.equal(claimHasHandle(dir, { token: 'abc', handle: 'term_1' }), null)
})

test('a claim file with no token is not recorded or released', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  const bare = JSON.stringify({ url: URL, at: 0 })
  writeFileSync(first.path, bare)
  recordHandle({ path: first.path, url: URL, handle: 'term_a', now: 1 })
  releaseClaim({ path: first.path })
  assert.equal(readFileSync(first.path, 'utf8'), bare)
})

test('a fresh lock stops a handle write and a release', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  mkdirSync(`${first.path}.lock`)
  assert.equal(recordHandle({ path: first.path, url: URL, token: first.token, handle: 'term_a', now: 1 }), false)
  assert.equal(releaseClaim(first), false)
  assert.equal(readFileSync(first.path, 'utf8'), JSON.stringify({ url: URL, at: 0, token: first.token }))
})

test('releaseClaim leaves a recorded tab', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, isAlive: () => true })
  recordHandle({ ...first, url: URL, handle: 'term_a' })
  releaseClaim(first)
  assert.equal(claimReview({ dir, url: URL, isAlive: () => true }).ok, false)
})

test('releaseTab drops only the claim of that review and tab', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, isAlive: () => true })
  assert.equal(releaseTab({ ...first, handle: 'term_a' }), false)
  assert.equal(releaseTab({ path: first.path, token: first.token }), false)
  assert.equal(releaseTab({ path: join(dir, 'gone', 'claim.json'), token: first.token, handle: 'term_a' }), false)
  recordHandle({ ...first, url: URL, handle: 'term_a' })
  assert.equal(releaseTab({ ...first, handle: 'term_b' }), false)
  assert.equal(releaseTab({ ...first, token: 'other', handle: 'term_a' }), false)
  assert.equal(releaseTab({ ...first, handle: 'term_a' }), true)
  assert.equal(claimReview({ dir, url: URL, isAlive: () => true }).ok, true)
})

test('a dangling lock is not held', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  symlinkSync('/no/such/lock-target', `${first.path}.lock`)
  assert.equal(claimReview({ dir, url: URL, now: CLAIM_GRACE_MS, isAlive: () => false }).ok, true)
})

test('a leftover retired lock does not block a takeover', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  const lock = `${first.path}.lock`
  mkdirSync(lock)
  utimesSync(lock, new Date(0), new Date(0))
  const retired = retiredPath(lock)
  mkdirSync(retired)
  writeFileSync(join(retired, 'kept'), '')
  assert.equal(claimReview({ dir, url: URL, now: CLAIM_GRACE_MS, isAlive: () => false }).ok, true)
})

test('retired names that are a full directory or a file do not block a takeover', t => {
  const dir = registry(t)
  const block = (url, plant) => {
    const first = claimReview({ dir, url, now: 0, isAlive: () => true })
    const lock = `${first.path}.lock`
    mkdirSync(lock)
    utimesSync(lock, new Date(0), new Date(0))
    plant(retiredPath(lock))
    assert.equal(claimReview({ dir, url, now: CLAIM_GRACE_MS, isAlive: () => false }).ok, true, url)
  }
  block(URL, retired => {
    mkdirSync(retired)
    writeFileSync(join(retired, 'kept'), '')
  })
  block(`${URL}#file`, retired => writeFileSync(retired, ''))
})

test('a lock that cannot be renamed is left in place', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  const before = readFileSync(first.path)
  const lock = `${first.path}.lock`
  mkdirSync(lock)
  utimesSync(lock, new Date(0), new Date(0))
  assert.equal(spawnSync('chflags', ['uchg', lock]).status, 0)
  try {
    assert.equal(claimReview({ dir, url: URL, now: CLAIM_GRACE_MS, isAlive: () => false }).ok, false)
    assert.deepEqual(readFileSync(first.path), before)
  } finally {
    spawnSync('chflags', ['nouchg', lock])
  }
})

test('a retry that cannot rename the lock leaves the claim and surfaces the error', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  const before = readFileSync(first.path)
  const lock = `${first.path}.lock`
  mkdirSync(lock)
  utimesSync(lock, new Date(0), new Date(0))
  const hookDir = mkdtempSync(join(tmpdir(), 'review-rename-hook-'))
  t.after(() => rmSync(hookDir, { recursive: true, force: true }))
  writeFileSync(join(hookDir, 'register.mjs'), `import { registerHooks } from 'node:module'
const shim = new URL('./fs-shim.mjs', import.meta.url).href
registerHooks({
  resolve (specifier, context, nextResolve) {
    if (specifier === 'node:fs' && context.parentURL?.endsWith('/registry.mjs')) {
      return { url: shim, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  }
})
`)
  writeFileSync(join(hookDir, 'fs-shim.mjs'), `import * as fs from 'node:fs'
let n = 0
export const renameSync = (from, to) => {
  n += 1
  if (n === 1) {
    const error = new Error('ENOTEMPTY')
    error.code = 'ENOTEMPTY'
    throw error
  }
  if (n === 2) {
    const error = new Error('EPERM')
    error.code = 'EPERM'
    throw error
  }
  return fs.renameSync(from, to)
}
export const linkSync = fs.linkSync
export const mkdirSync = fs.mkdirSync
export const readdirSync = fs.readdirSync
export const readFileSync = fs.readFileSync
export const rmSync = fs.rmSync
export const statSync = fs.statSync
export const writeFileSync = fs.writeFileSync
`)
  const registryHref = new globalThis.URL('./registry.mjs', import.meta.url).href
  const child = spawnSync(process.execPath, [
    '--import',
    join(hookDir, 'register.mjs'),
    '--input-type=module',
    '-e',
    `import { claimReview, CLAIM_GRACE_MS } from ${JSON.stringify(registryHref)}
     try {
       const result = claimReview({ dir: ${JSON.stringify(dir)}, url: ${JSON.stringify(URL)}, now: CLAIM_GRACE_MS, isAlive: () => false })
       process.stdout.write('returned ' + result.ok)
     } catch (error) {
       process.stdout.write('threw ' + error.code)
     }`
  ], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  assert.equal(child.stdout, 'threw EPERM')
  assert.deepEqual(readFileSync(first.path), before)
})

test('an unwritable claim directory fails closed', t => {
  const dir = registry(t)
  claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  chmodSync(dir, 0o500)
  try {
    assert.throws(() => claimReview({ dir, url: URL, now: CLAIM_GRACE_MS, isAlive: () => false }), { code: 'EACCES' })
  } finally {
    chmodSync(dir, 0o700)
  }
})

test('an unreadable claim is left in place', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  chmodSync(first.path, 0o000)
  try {
    assert.throws(() => claimReview({ dir, url: URL, now: CLAIM_GRACE_MS, isAlive: () => false }), { code: 'EACCES' })
    assert.equal(existsSync(first.path), true)
  } finally {
    chmodSync(first.path, 0o600)
  }
})

test('releaseClaim of a missing file does nothing', t => {
  const dir = registry(t)
  releaseClaim({ path: join(dir, 'missing.json') })
})

test('releaseClaim leaves a claim that is not readable json', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  writeFileSync(first.path, '{')
  releaseClaim(first)
  assert.equal(readFileSync(first.path, 'utf8'), '{')
})

test('a claim temporary that is a directory is not treated as an existing claim', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  rmSync(first.path)
  mkdirSync(`${first.path}.${process.pid}.tmp`)
  assert.throws(() => claimReview({ dir, url: URL, now: 1, isAlive: () => true }), { code: 'EISDIR' })
})

test('a released claim frees the pull request, and other pull requests are independent', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, isAlive: () => true })
  assert.equal(claimReview({ dir, url: `${URL}1`, isAlive: () => true }).ok, true)
  assert.equal(releaseClaim(first), true)
  assert.equal(claimReview({ dir, url: URL, isAlive: () => true }).ok, true)
})

test('one of two racing takeovers wins', async t => {
  const dir = registry(t)
  for (let round = 0; round < 10; round++) {
    for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true })
    assert.equal(claimReview({ dir, url: URL, now: 0, isAlive: () => false }).ok, true)
    const results = await Promise.all([
      takeOver(dir, URL, CLAIM_GRACE_MS),
      takeOver(dir, URL, CLAIM_GRACE_MS)
    ])
    assert.deepEqual(results.sort(), ['no', 'ok'])
  }
})

test('the claims that can hold a workspace are the recorded and the still starting', t => {
  const dir = registry(t)
  const now = CLAIM_GRACE_MS * 2
  const write = (name, claim) => writeFileSync(join(dir, name), JSON.stringify(claim))
  write('recorded.json', { handle: 'term_1', at: 0 })
  write('starting.json', { token: 'starting', at: now - 1 })
  write('abandoned.json', { token: 'abandoned', at: 0 })
  write('left.json.1.tmp', { handle: 'term_2', at: 0 })
  writeFileSync(join(dir, 'broken.json'), '{')
  symlinkSync(join(dir, 'renamed-meanwhile'), join(dir, 'vanished.json'))
  const held = recordedOrStartingClaims(dir, now).map(claim => claim.handle ?? claim.token ?? claim.at)
  assert.deepEqual(held.sort(), [now, 'starting', 'term_1'].sort())
})

test('a tab left open stops counting as a review but still holds its workspace', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, isAlive: () => true })
  recordHandle({ ...first, url: URL, handle: 'term_1' })
  assert.equal(releaseTab({ ...first, handle: 'term_1' }), true)
  assert.deepEqual(recordedOrStartingClaims(dir).map(claim => claim.handle), ['term_1'])
  assert.equal(claimReview({ dir, url: URL, isAlive: () => true }).ok, true)
})

test('a claim taken over from a tab that did not answer still holds its workspace', t => {
  const dir = registry(t)
  const first = claimReview({ dir, url: URL, isAlive: () => true })
  recordHandle({ ...first, url: URL, handle: 'term_1' })
  const second = claimReview({ dir, url: URL, isAlive: () => false })
  recordHandle({ ...second, url: URL, handle: 'term_2' })
  assert.deepEqual(recordedOrStartingClaims(dir).map(claim => claim.handle).sort(), ['term_1', 'term_2'])
})

test('a claim taken over before it recorded a tab leaves nothing behind', t => {
  const dir = registry(t)
  claimReview({ dir, url: URL, now: 0, isAlive: () => true })
  assert.equal(claimReview({ dir, url: URL, now: CLAIM_GRACE_MS, isAlive: () => true }).ok, true)
  assert.equal(readdirSync(dir).length, 1)
})
