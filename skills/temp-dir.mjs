import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(tmpdir(), `dotfiles-tests-${process.getuid()}`)
const OWN = join(ROOT, String(process.pid))

const isRunning = pid => {
  try {
    return process.kill(pid, 0)
  } catch (error) {
    return error.code === 'EPERM'
  }
}

const remove = dir => {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    process.stderr.write(`temp-dir: ${error.message}\n`)
  }
}

mkdirSync(ROOT, { recursive: true })
for (const owner of readdirSync(ROOT)) {
  if (!isRunning(Number(owner))) remove(join(ROOT, owner))
}
process.on('exit', () => remove(OWN))

export const tempDir = prefix => {
  mkdirSync(OWN, { recursive: true })
  return mkdtempSync(join(OWN, prefix))
}
