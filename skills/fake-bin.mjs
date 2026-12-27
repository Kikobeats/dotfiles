import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const fakeBin = (t, name, source) => {
  const bin = mkdtempSync(join(tmpdir(), `fake-${name}-`))
  t.after(() => rmSync(bin, { recursive: true }))
  if (source) {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${source}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  return bin
}

export const runEval = (t, script, claude) =>
  spawnSync(process.execPath, [join(import.meta.dirname, script)], {
    encoding: 'utf8',
    env: { ...process.env, PATH: fakeBin(t, 'claude', claude) }
  })
