import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export const fakeBin = (t, name, source) => {
  const bin = mkdtempSync(join(tmpdir(), `fake-${name}-`))
  t.after(() => rmSync(bin, { recursive: true }))
  if (source) {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${source}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  return bin
}

const READ_PROMPT = "require('node:fs').readFileSync(0)"

export const runEval = (t, script, claude) =>
  spawnSync(process.execPath, [resolve(import.meta.dirname, script)], {
    encoding: 'utf8',
    env: { ...process.env, PATH: fakeBin(t, 'claude', claude && `${READ_PROMPT}\n${claude}`) }
  })
