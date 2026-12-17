import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const CLAIM_GRACE_MS = 120_000

const claimPath = (dir, url) => join(dir, `${encodeURIComponent(url)}.json`)

const readClaim = path => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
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

const isHeld = (claim, now, isAlive) => (claim.handle ? isAlive(claim.handle) : now - claim.at < CLAIM_GRACE_MS)

export const claimReview = ({ dir, url, now = Date.now(), isAlive }) => {
  mkdirSync(dir, { recursive: true })
  const path = claimPath(dir, url)
  for (let attempt = 0; attempt < 2; attempt++) {
    if (createExclusive(path, { url, at: now })) return { ok: true, path }
    const held = readClaim(path)
    if (held && isHeld(held, now, isAlive)) return { ok: false, handle: held.handle ?? null }
    rmSync(path, { force: true })
  }
  return { ok: false, handle: null }
}

export const recordHandle = ({ path, url, handle, now = Date.now() }) => {
  publish(path, JSON.stringify({ url, at: now, handle }), temporary => renameSync(temporary, path))
}

export const releaseClaim = ({ path }) => rmSync(path, { force: true })
