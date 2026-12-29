import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const created = []

process.on('exit', () => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true })
})

export const tempDir = prefix => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  created.push(dir)
  return dir
}
