import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { once } from 'node:events'
import { HOOKS_DIR } from './hooks.mjs'
import { elapsedSeconds, runawayShells } from './hooks/orphan-shells.mjs'

const HOOK = join(HOOKS_DIR, 'orphan-shells.mjs')
const HOME = '/Users/someone'
const SNAPSHOT = `${HOME}/.claude/shell-snapshots/snapshot-zsh-1-abc.sh`
const BUSY_LOOP = `/bin/zsh -c source ${SNAPSHOT} 2>/dev/null || true && eval 'for j in $(seq 10); do (while :; do :; done) & done'`

const psLine = ({ pid = 4242, ppid = 1, cpu = 80, elapsed = '05:05:01', command = BUSY_LOOP } = {}) =>
  `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${cpu} ${elapsed} ${command}`

const pidsOf = psOutput => runawayShells(psOutput, HOME).map(({ pid }) => pid)

test('elapsed time reads every ps format', () => {
  assert.equal(elapsedSeconds('00:42'), 42)
  assert.equal(elapsedSeconds('12:00'), 720)
  assert.equal(elapsedSeconds('05:05:01'), 18_301)
  assert.equal(elapsedSeconds('10-10:34:04'), 10 * 86_400 + 38_044)
})

test('an orphaned Claude tool shell burning CPU for over ten minutes is a runaway', () => {
  assert.deepEqual(pidsOf(psLine()), [4242])
})

test('a bash tool shell is caught too', () => {
  const command = `/bin/bash -c source ${HOME}/.claude/shell-snapshots/snapshot-bash-1.sh && eval 'yes > /dev/null'`
  assert.deepEqual(pidsOf(psLine({ command })), [4242])
})

test('a shell that still has its Claude parent is left alone', () => {
  assert.deepEqual(pidsOf(psLine({ ppid: 3107 })), [])
})

test('an orphaned shell that is idle is left alone', () => {
  assert.deepEqual(pidsOf(psLine({ cpu: 0.3 })), [])
})

test('an orphaned shell younger than ten minutes is left alone', () => {
  assert.deepEqual(pidsOf(psLine({ elapsed: '09:59' })), [])
  assert.deepEqual(pidsOf(psLine({ elapsed: '10:00' })), [4242])
})

test('a busy orphan that is not a Claude tool shell is left alone', () => {
  assert.deepEqual(pidsOf(psLine({ command: '/usr/bin/node server.js' })), [])
  assert.deepEqual(pidsOf(psLine({ command: '/bin/zsh -c source /tmp/.claude/shell-snapshots/x.sh' })), [])
  assert.deepEqual(pidsOf(psLine({ command: '/System/Library/fseventsd' })), [])
})

test('only the runaways in a mixed listing are picked', () => {
  const listing = [
    psLine({ pid: 1, ppid: 0, command: '/sbin/launchd' }),
    psLine({ pid: 333, cpu: 116.6, elapsed: '10-10:34:04', command: '/System/Library/fseventsd' }),
    psLine({ pid: 44785 }),
    psLine({ pid: 44786 }),
    psLine({ pid: 50000, ppid: 777 }),
    'garbage line'
  ].join('\n')
  assert.deepEqual(pidsOf(listing), [44785, 44786])
})

test('the hook kills a runaway and tells the user, and stays quiet when there is none', async () => {
  const victim = spawn('sleep', ['60'], { stdio: 'ignore' })
  const exited = once(victim, 'exit')
  const dir = mkdtempSync(join(tmpdir(), 'orphan-shells-'))
  const home = join(dir, 'home')
  const command = `/bin/zsh -c source ${home}/.claude/shell-snapshots/snapshot-zsh-1.sh && eval '(while :; do :; done) &'`
  const stubPs = listing => writeFileSync(join(dir, 'ps'), `#!/bin/sh\ncat <<'PS'\n${listing}\nPS\n`, { mode: 0o755 })
  const runHook = () =>
    spawnSync(process.execPath, [HOOK], {
      encoding: 'utf8',
      env: { HOME: home, PATH: [dir, '/bin', '/usr/bin'].join(delimiter) },
      input: '{}'
    })

  stubPs(psLine({ pid: victim.pid, command }))
  const { status, stdout } = runHook()
  const [, signal] = await exited

  assert.equal(status, 0)
  assert.equal(signal, 'SIGTERM')
  const { systemMessage } = JSON.parse(stdout)
  assert.match(systemMessage, /^Killed 1 orphaned Claude shell burning CPU:/)
  assert.match(systemMessage, new RegExp(`${victim.pid} \\(80% CPU\\): while :; do :; done`))

  stubPs(psLine({ pid: victim.pid, cpu: 0 }))
  const quiet = runHook()
  assert.equal(quiet.status, 0)
  assert.equal(quiet.stdout, '')
})
