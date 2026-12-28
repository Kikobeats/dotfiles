import { createHash, randomBytes } from 'node:crypto'
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const CLAIM_GRACE_MS = 120_000

const claimPath = (dir, url) => join(dir, `${createHash('sha256').update(url).digest('hex')}.json`)

const withinGrace = (at, now) => now - at < CLAIM_GRACE_MS

const readRaw = path => {
  try {
    return readFileSync(path)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

const CLAIM_PREFIX = /^(?:\uFEFF|[ \t\n\r])+/

const parseClaim = raw => {
  try {
    return JSON.parse(raw.toString('utf8').replace(CLAIM_PREFIX, ''))
  } catch {
    return null
  }
}

const publish = (path, body, place) => {
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, body)
  try {
    place(temporary)
  } finally {
    rmSync(temporary, { force: true })
  }
}

const createExclusive = (path, claim) => {
  try {
    publish(path, JSON.stringify(claim), temporary => linkSync(temporary, path))
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

const lockHeld = lock => {
  try {
    return withinGrace(statSync(lock).mtimeMs, Date.now())
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

const retireLock = (lock, retired) => {
  try {
    renameSync(lock, retired)
    return true
  } catch (error) {
    if (error.code !== 'ENOTEMPTY' && error.code !== 'ENOTDIR') return false
    rmSync(retired, { recursive: true, force: true })
  }
  renameSync(lock, retired)
  return true
}

export const retiredPath = lock => `${lock}.${process.pid}.old`

const breakStaleLock = lock => {
  const retired = retiredPath(lock)
  if (!retireLock(lock, retired)) return
  rmSync(retired, { recursive: true, force: true })
}

const takeLock = lock => {
  for (let turn = 0; turn < 2; turn++) {
    try {
      mkdirSync(lock)
      return true
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (lockHeld(lock)) return false
      breakStaleLock(lock)
    }
  }
  return false
}

const underLock = (path, body) => {
  const lock = `${path}.lock`
  if (takeLock(lock) !== true) return { locked: false }
  try {
    return { locked: true, value: body() }
  } finally {
    rmSync(lock, { recursive: true, force: true })
  }
}

const openTabPath = (path, handle) => path.replace(/\.json$/, `.${handle}.json`)

const isHeld = (claim, now, isAlive) => (claim.handle ? isAlive(claim.handle) : withinGrace(claim.at, now))

const listedClaim = (path, now) => {
  const raw = readRaw(path)
  return raw ? parseClaim(raw) : { at: now }
}

export const recordedOrStartingClaims = (dir, now = Date.now()) =>
  readdirSync(dir)
    .filter(name => name.endsWith('.json'))
    .map(name => listedClaim(join(dir, name), now))
    .filter(claim => claim && isHeld(claim, now, () => true))

export const claimReview = ({ dir, url, now = Date.now(), isAlive }) => {
  mkdirSync(dir, { recursive: true })
  const path = claimPath(dir, url)
  for (let attempt = 0; attempt < 2; attempt++) {
    const observed = underLock(path, () => {
      const token = randomBytes(16).toString('hex')
      if (createExclusive(path, { url, at: now, token })) return { created: true, token }
      return { created: false, raw: readRaw(path) }
    })
    if (!observed.locked) return { ok: false, handle: null }
    if (observed.value.created) return { ok: true, path, token: observed.value.token }
    const held = parseClaim(observed.value.raw)
    if (held && isHeld(held, now, isAlive)) return { ok: false, handle: held.handle ?? null }
    const removed = underLock(path, () => {
      const current = readRaw(path)
      if (current !== null && !current.equals(observed.value.raw)) return false
      if (current !== null && held?.handle) renameSync(path, openTabPath(path, held.handle))
      else rmSync(path, { force: true })
      return true
    })
    if (!removed.value) return { ok: false, handle: null }
  }
  return { ok: false, handle: null }
}

const applied = result => result.value === true

export const recordHandle = ({ path, url, handle, token, now = Date.now() }) =>
  applied(underLock(path, () => {
    const current = parseClaim(readRaw(path))
    if (!current || current.url !== url || current.token !== token || !current.token || current.handle) return false
    publish(path, JSON.stringify({ url, at: now, token, handle }), temporary => renameSync(temporary, path))
    return true
  }))

const retireClaimIf = (path, isOwn, retire) =>
  applied(underLock(path, () => {
    const current = parseClaim(readRaw(path))
    if (!current?.token || !isOwn(current)) return false
    retire()
    return true
  }))


export const releaseClaim = ({ path, token }) =>
  retireClaimIf(path, claim => claim.token === token && !claim.handle, () => rmSync(path, { force: true }))

export const releaseTab = ({ path, token, handle }) => {
  try {
    const isOwn = claim => claim.token === token && Boolean(handle) && claim.handle === handle
    return retireClaimIf(path, isOwn, () => renameSync(path, openTabPath(path, handle)))
  } catch {
    return false
  }
}

export const claimHasHandle = (path, { token, handle }) => {
  if (!token || !handle) return false
  try {
    const raw = readRaw(path)
    if (!raw) return false
    const claim = parseClaim(raw)
    return Boolean(claim && claim.token === token && claim.handle === handle)
  } catch {
    return null
  }
}
