import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const LOCK_WAIT_MS = 30 * 60 * 1000
const SQLITE_BUSY = 5
const held = new Set()

const take = (path, timeout) => {
  const database = new DatabaseSync(path, { timeout })
  try {
    database.exec('BEGIN EXCLUSIVE')
    return database
  } catch (error) {
    database.close()
    throw error
  }
}

export const lockSkills = (home = homedir()) => {
  const dir = join(home, '.agents')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'skills.lock')
  let database
  try {
    database = take(path, 0)
  } catch (error) {
    if (error.errcode !== SQLITE_BUSY) throw error
    console.error('Waiting for another skills install to finish')
    database = take(path, LOCK_WAIT_MS)
  }
  held.add(database)
  return () => {
    held.delete(database)
    database.close()
  }
}
