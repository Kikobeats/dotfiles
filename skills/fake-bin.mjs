import { spawnSync } from 'node:child_process'
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tempDir } from './temp-dir.mjs'

export const fakeBin = (t, name, source) => {
  const bin = tempDir(`fake-${name}-`)
  t.after(() => rmSync(bin, { recursive: true }))
  if (source) {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${source}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  return bin
}

const READ_PROMPT = "const prompt = require('node:fs').readFileSync(0, 'utf8')"

export const runEval = (t, script, claude) =>
  spawnSync(process.execPath, [resolve(import.meta.dirname, script)], {
    encoding: 'utf8',
    env: { ...process.env, PATH: fakeBin(t, 'claude', claude && `${READ_PROMPT}\n${claude}`) }
  })
