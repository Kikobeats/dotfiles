#!/usr/bin/env node
import { execFile } from 'child_process'
import { homedir } from 'os'
import { join } from 'path'
import { promisify } from 'util'

const run = promisify(execFile)

const LAUNCHD_PID = 1
const MIN_CPU_PERCENT = 50
const MIN_AGE_SECONDS = 10 * 60
const PS_TIMEOUT_MS = 5_000
const COMMAND_PREVIEW = 120
const SECONDS_PER = { day: 86_400, hour: 3_600, minute: 60 }
const PS_LINE = /^\s*(?<pid>\d+)\s+(?<ppid>\d+)\s+(?<cpu>[\d.]+)\s+(?<elapsed>\S+)\s+(?<command>.+)$/

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const toolShellPattern = home =>
  new RegExp(`^\\S*/(?:zsh|bash) -c source ${escapeRegExp(join(home, '.claude', 'shell-snapshots'))}/`)

export const elapsedSeconds = elapsed => {
  const [days, clock] = elapsed.includes('-') ? elapsed.split('-') : ['0', elapsed]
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
      cpu: Number(cpu),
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

const loopOf = command => {
  const loop = command.match(/while[^;]*;\s*do[^']*?done/)?.[0] ?? command
  return loop.slice(0, COMMAND_PREVIEW)
}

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
    maxBuffer: 16 * 1024 * 1024
  }).catch(() => ({ stdout: '' }))
  const killed = reap(runawayShells(stdout))
  if (!killed.length) return
  const lines = killed.map(({ pid, cpu, command }) => `${pid} (${cpu}% CPU): ${loopOf(command)}`)
  console.log(
    JSON.stringify({
      systemMessage: `Killed ${killed.length} orphaned Claude shell${killed.length === 1 ? '' : 's'} burning CPU:\n${lines.join('\n')}`
    })
  )
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
