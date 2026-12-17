import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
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
  if (raw === null) return null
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
  try {
    renameSync(lock, retired)
    return true
  } catch {
    return false
  }
}

const breakStaleLock = (lock, attempt) => {
  const retired = `${lock}.${process.pid}.${attempt}.old`
  if (!retireLock(lock, retired)) return
  rmSync(retired, { recursive: true, force: true })
}

const takeLock = (lock, attempt) => {
  for (let turn = 0; turn < 2; turn++) {
    try {
      mkdirSync(lock)
      return true
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (lockHeld(lock)) return false
      breakStaleLock(lock, attempt)
    }
  }
  return false
}

const underLock = (path, body) => {
  const lock = `${path}.lock`
  for (let attempt = 0; attempt < 2; attempt++) {
    if (takeLock(lock, attempt) !== true) continue
    try {
      return { locked: true, value: body() }
    } finally {
      rmSync(lock, { recursive: true, force: true })
    }
  }
  return { locked: false }
}

const isHeld = (claim, now, isAlive) => (claim.handle ? isAlive(claim.handle) : withinGrace(claim.at, now))

export const claimReview = ({ dir, url, now = Date.now(), isAlive }) => {
  mkdirSync(dir, { recursive: true })
  const path = claimPath(dir, url)
  for (let attempt = 0; attempt < 2; attempt++) {
    const observed = underLock(path, () => {
      if (createExclusive(path, { url, at: now })) return { created: true }
      return { created: false, raw: readRaw(path) }
    })
    if (!observed.locked) return { ok: false, handle: null }
    if (observed.value.created) return { ok: true, path }
    const held = parseClaim(observed.value.raw)
    if (held && isHeld(held, now, isAlive)) return { ok: false, handle: held.handle ?? null }
    const removed = underLock(path, () => {
      const current = readRaw(path)
      if (current !== null && !current.equals(observed.value.raw)) return false
      rmSync(path, { force: true })
      return true
    })
    if (!removed.value) return { ok: false, handle: null }
  }
  return { ok: false, handle: null }
}

export const recordHandle = ({ path, url, handle, now = Date.now() }) => {
  underLock(path, () => {
    const current = parseClaim(readRaw(path))
    if (!current || current.url !== url || current.handle) return
    publish(path, JSON.stringify({ url, at: now, handle }), temporary => renameSync(temporary, path))
  })
}

export const releaseClaim = ({ path }) => {
  underLock(path, () => {
    const current = parseClaim(readRaw(path))
    if (!current || current.handle) return
    rmSync(path, { force: true })
  })
}
