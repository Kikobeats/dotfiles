import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import test from 'node:test'

import { openUrlArgv } from './hooks/opener.ts'

const URL = 'https://github.com/kikobeats/dotfiles/pull/27?a=1&b=$(touch pwned)'
const RETURNS_WITHIN_MS = 5_000
const HOST_TOOLS = ['sh', 'sleep']

const hostTool = name => {
  const found = (process.env.PATH ?? '').split(delimiter).map(dir => join(dir, name)).find(existsSync)
  if (!found) throw new Error(`${name} is not on PATH`)
  return found
}

const sandbox = (t, { system, browsers = {} }) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'open-pr-opener-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bin = join(dir, 'bin')
  const opened = join(dir, 'opened')
  mkdirSync(bin)
  const fake = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  for (const tool of HOST_TOOLS) symlinkSync(hostTool(tool), join(bin, tool))
  fake('uname', `echo ${system}`)
  for (const [name, after] of Object.entries(browsers)) fake(name, `printf '%s\\n' "$1" > '${opened}'\n${after}`)
  const [cmd, ...args] = openUrlArgv(URL)
  const started = Date.now()
  const run = spawnSync(cmd, args, { cwd: dir, encoding: 'utf8', env: { PATH: bin }, timeout: 20_000 })
  const read = () => (existsSync(opened) ? readFileSync(opened, 'utf8').trim() : null)
  return { run, elapsed: Date.now() - started, read, pwned: () => existsSync(join(dir, 'pwned')) }
}

const waitFor = async read => {
  for (let tries = 0; tries < 50 && read() === null; tries++) await new Promise(resolve => setTimeout(resolve, 20))
  return read()
}

test('macOS opens the url with open, as data the shell never runs', async t => {
  const { run, elapsed, read, pwned } = sandbox(t, { system: 'Darwin', browsers: { open: 'exit 0' } })
  assert.equal(run.status, 0, run.stderr)
  assert.ok(elapsed < RETURNS_WITHIN_MS, `took ${elapsed}ms`)
  assert.equal(await waitFor(read), URL)
  assert.equal(pwned(), false)
})

test('macOS reports why open failed', t => {
  const { run } = sandbox(t, { system: 'Darwin', browsers: { open: 'echo "No application knows how to open URL" >&2; exit 1' } })
  assert.equal(run.status, 1)
  assert.equal(run.stderr.trim(), 'No application knows how to open URL')
})

test('linux returns at once when xdg-open hands the url to a browser', async t => {
  const { run, elapsed, read, pwned } = sandbox(t, { system: 'Linux', browsers: { 'xdg-open': 'exit 0' } })
  assert.equal(run.status, 0, run.stderr)
  assert.ok(elapsed < 1_000, `took ${elapsed}ms`)
  assert.equal(await waitFor(read), URL)
  assert.equal(pwned(), false)
})

test('linux returns soon even when xdg-open runs the browser in the foreground', async t => {
  const { run, elapsed, read, pwned } = sandbox(t, { system: 'Linux', browsers: { 'xdg-open': 'exec sleep 30' } })
  assert.equal(run.status, 0, run.stderr)
  assert.ok(elapsed < RETURNS_WITHIN_MS, `took ${elapsed}ms`)
  assert.equal(await waitFor(read), URL)
  assert.equal(pwned(), false)
})

test('linux reports a failing xdg-open', t => {
  const { run, elapsed } = sandbox(t, { system: 'Linux', browsers: { 'xdg-open': 'echo "no method available" >&2; exit 3' } })
  assert.equal(run.status, 3)
  assert.equal(run.stderr.trim(), 'xdg-open failed with exit code 3')
  assert.ok(elapsed < 1_000, `took ${elapsed}ms`)
})

test('linux without xdg-open fails and says why', t => {
  const { run } = sandbox(t, { system: 'Linux' })
  assert.equal(run.status, 127)
  assert.equal(run.stderr.trim(), 'xdg-open not found')
})
