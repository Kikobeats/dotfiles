import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installArgs, installOrca } from './orca.mjs'

const report = ({ ok = true, leftAloneCount = 0, notInstalled = [], skills = [{ name: 'orca-cli', line: 'Installed' }] } = {}) =>
  JSON.stringify({ executed: true, summary: { ok, exitCode: ok ? 0 : 1, leftAloneCount, skills }, notInstalled })

const recorder = respond => {
  const calls = []
  const run = async (binary, args) => {
    calls.push([binary, ...args].join(' '))
    return respond()
  }
  return { calls, run }
}

const withCode = code => Object.assign(new Error(code), { code })

test('asks orca for every skill, as JSON, without forcing over edited copies', () => {
  assert.deepEqual(installArgs(['orca-cli', 'orchestration']), [
    'skills', 'install', '--skill', 'orca-cli', '--skill', 'orchestration', '--json'
  ])
})

test('reports each skill line from the orca summary', async () => {
  const { calls, run } = recorder(() => ({ stdout: report() }))

  const result = await installOrca({ run })

  assert.deepEqual(calls, ['orca skills install --skill orca-cli --json'])
  assert.deepEqual(result, { status: 'installed', output: 'orca-cli: Installed', warning: '' })
})

test('warns when orca leaves a location alone or misses a skill', async () => {
  const { run } = recorder(() => ({ stdout: report({ leftAloneCount: 1, notInstalled: ['orchestration'] }) }))

  const { warning } = await installOrca({ run })

  assert.equal(warning, '1 location(s) left alone, run `orca skills install --skill orca-cli --force` to replace them; not installed: orchestration')
})

test('skips without a warning when orca is not on PATH', async () => {
  const { run } = recorder(() => { throw withCode('ENOENT') })

  assert.deepEqual(await installOrca({ run }), { status: 'skipped', output: 'skipped, orca not on PATH' })
})

test('surfaces the message from the JSON error orca prints on failure', async () => {
  const stdout = JSON.stringify({ ok: false, error: { code: 'invalid_argument', message: 'Unknown skill "nope".' } })
  const { run } = recorder(() => { throw Object.assign(new Error('exited 1'), { stdout }) })

  assert.deepEqual(await installOrca({ run, skills: ['nope'] }), { status: 'failed', warning: 'Unknown skill "nope".' })
})

test('falls back to stderr when the failure output is not JSON', async () => {
  const { run } = recorder(() => { throw Object.assign(new Error('exited 1'), { stdout: '', stderr: 'boom\nmore' }) })

  assert.deepEqual(await installOrca({ run }), { status: 'failed', warning: 'boom' })
})

test('fails on output that is not an orca report', async () => {
  const { run } = recorder(() => ({ stdout: 'Usage: orca ...\nmore' }))

  assert.deepEqual(await installOrca({ run }), { status: 'failed', warning: 'unexpected output: Usage: orca ...' })
})

test('fails on empty output or a summary without skills', async () => {
  for (const stdout of ['', JSON.stringify({ summary: { ok: true } })]) {
    const { run } = recorder(() => ({ stdout }))
    const { status, warning } = await installOrca({ run })
    assert.equal(status, 'failed')
    assert.match(warning, /^unexpected output: /)
  }
})

test('keeps the skill lines when orca exits 1 because a location failed', async () => {
  const stdout = report({ ok: false, skills: [{ name: 'orca-cli', line: 'Failed: ~/.claude/skills/orca-cli is not writable' }] })
  const { run } = recorder(() => { throw Object.assign(new Error('The command spawned as:\n\n  orca'), { stdout, stderr: '' }) })

  assert.deepEqual(await installOrca({ run }), {
    status: 'failed',
    output: 'orca-cli: Failed: ~/.claude/skills/orca-cli is not writable',
    warning: 'exit code 1'
  })
})
