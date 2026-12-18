#!/usr/bin/env node
import { execFile } from 'child_process'
import { realpathSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { promisify } from 'util'

const run = promisify(execFile)

const LAUNCHD_PID = 1
const MIN_CPU_PERCENT = 50
const MIN_AGE_SECONDS = 10 * 60
const PS_TIMEOUT_MS = 5_000
const PS_MAX_BUFFER_BYTES = 16 * 1024 * 1024
const COMMAND_PREVIEW = 120
const SECONDS_PER = { day: 86_400, hour: 3_600, minute: 60 }
const PS_LINE = /^\s*(?<pid>\d+)\s+(?<ppid>\d+)\s+(?<cpu>\d+(?:[.,]\d+)?)\s+(?<elapsed>\S+)\s+(?<command>.+)$/

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const toolShellPattern = home =>
  new RegExp(`^\\S*/(?:zsh|bash) -c source ${escapeRegExp(join(home, '.claude', 'shell-snapshots'))}/`)

export const elapsedSeconds = elapsed => {
  const [clock, days = 0] = elapsed.split('-').reverse()
  const [seconds = 0, minutes = 0, hours = 0] = clock.split(':').map(Number).reverse()
  return Number(days) * SECONDS_PER.day + hours * SECONDS_PER.hour + minutes * SECONDS_PER.minute + seconds
}

export const runawayShells = (psOutput, home = homedir()) => {
  const isToolShell = toolShellPattern(home)
  return psOutput
    .split('\n')
    .map(line => line.match(PS_LINE)?.groups)
    .filter(Boolean)
    .map(({ pid, ppid, cpu, elapsed, command }) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      cpu: Number(cpu.replace(',', '.')),
      ageSeconds: elapsedSeconds(elapsed),
      command
    }))
    .filter(
      shell =>
        shell.ppid === LAUNCHD_PID &&
        shell.cpu >= MIN_CPU_PERCENT &&
        shell.ageSeconds >= MIN_AGE_SECONDS &&
        isToolShell.test(shell.command)
    )
}

const HARNESS_PREFIX = /^.*? && eval /
const HARNESS_SUFFIX = /(?: < \/dev\/null)? && pwd -P >\| \S+$/

export const commandPreview = command =>
  command.replace(HARNESS_PREFIX, '').replace(HARNESS_SUFFIX, '').slice(0, COMMAND_PREVIEW)

const reap = shells =>
  shells.filter(({ pid }) => {
    try {
      process.kill(pid, 'SIGTERM')
      return true
    } catch {
      return false
    }
  })

const main = async () => {
  await new Promise(resolve => process.stdin.on('end', resolve).resume())
  const { stdout } = await run('ps', ['-Ao', 'pid=,ppid=,pcpu=,etime=,command='], {
    timeout: PS_TIMEOUT_MS,
    maxBuffer: PS_MAX_BUFFER_BYTES
  }).catch(() => ({ stdout: '' }))
  const signalled = reap(runawayShells(stdout))
  if (!signalled.length) return
  const lines = signalled.map(({ pid, cpu, command }) => `${pid} (${cpu}% CPU): ${commandPreview(command)}`)
  console.log(
    JSON.stringify({
      systemMessage: `Sent SIGTERM to ${signalled.length} orphaned Claude shell${signalled.length === 1 ? '' : 's'} burning CPU:\n${lines.join('\n')}`
    })
  )
}

if (realpathSync(process.argv[1]) === import.meta.filename) await main()
