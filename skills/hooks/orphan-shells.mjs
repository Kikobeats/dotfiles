#!/usr/bin/env node
import { execFile } from 'child_process'
import { realpathSync } from 'fs'
import { promisify } from 'util'

const run = promisify(execFile)

const LAUNCHD_PID = 1
const MIN_CPU_PERCENT = 50
const MIN_AGE_SECONDS = 10 * 60
const PS_TIMEOUT_MS = 5_000
const PS_MAX_BUFFER_BYTES = 16 * 1024 * 1024
const COMMAND_PREVIEW = 120
const SECONDS_PER = { day: 86_400, hour: 3_600, minute: 60 }
const SOURCED_FILE = /^\S*\/(?:zsh|bash) -c source (?<word>(?:'[^']*'|"(?:\\.|[^"\\])*"|\\(?!012).|\$(?!['"({[])|[^\s'"\\;&|<>$`])+)/
const SNAPSHOT_FILE = /\/shell-snapshots\/snapshot-(?:zsh|bash)-/
const PS_LINE = /^\s*(?<pid>\d+)\s+(?<ppid>\d+)\s+(?<cpu>\d+(?:[.,]\d+)?)\s+(?<elapsed>\S+)\s+(?<command>.+)$/

export const elapsedSeconds = elapsed => {
  const [clock, days = 0] = elapsed.split('-').reverse()
  const [seconds = 0, minutes = 0, hours = 0] = clock.split(':').map(Number).reverse()
  return Number(days) * SECONDS_PER.day + hours * SECONDS_PER.hour + minutes * SECONDS_PER.minute + seconds
}

const processTable = psOutput =>
  psOutput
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

const sourcesSnapshot = command => SNAPSHOT_FILE.test(command.match(SOURCED_FILE)?.groups.word)

const isOrphanedToolShell = ({ ppid, ageSeconds, command }) =>
  ppid === LAUNCHD_PID && ageSeconds >= MIN_AGE_SECONDS && sourcesSnapshot(command)

export const runawayShells = psOutput => {
  const table = processTable(psOutput)
  const descendantsOf = ({ pid }) =>
    table.filter(({ ppid }) => ppid === pid).flatMap(child => [child, ...descendantsOf(child)])

  return table
    .filter(isOrphanedToolShell)
    .map(shell => {
      const descendants = descendantsOf(shell)
      const cpu = [shell, ...descendants].reduce((total, member) => total + member.cpu, 0)
      return { ...shell, cpu: Math.round(cpu * 10) / 10, descendants }
    })
    .filter(({ cpu }) => cpu >= MIN_CPU_PERCENT)
}

const HARNESS_PREFIX = /^.*? && eval /
const HARNESS_SUFFIX = /(?: < \/dev\/null)? && pwd -P >\| \S+$/

export const commandPreview = command =>
  command.replace(HARNESS_PREFIX, '').replace(HARNESS_SUFFIX, '').slice(0, COMMAND_PREVIEW)

const terminate = ({ pid }) => {
  try {
    process.kill(pid, 'SIGTERM')
    return true
  } catch {
    return false
  }
}

const reap = shells =>
  shells.filter(shell => [shell, ...shell.descendants].map(terminate).includes(true))

const counted = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`

const describeShell = ({ pid, cpu, command, descendants }) => {
  const tree = descendants.length ? `, ${counted(descendants.length, 'descendant')}` : ''
  return `${pid} (${cpu}% CPU${tree}): ${commandPreview(command)}`
}

const main = async () => {
  await new Promise(resolve => process.stdin.on('end', resolve).resume())
  const { stdout } = await run('ps', ['-Ao', 'pid=,ppid=,pcpu=,etime=,command='], {
    timeout: PS_TIMEOUT_MS,
    maxBuffer: PS_MAX_BUFFER_BYTES
  }).catch(() => ({ stdout: '' }))
  const signalled = reap(runawayShells(stdout))
  if (!signalled.length) return
  const lines = signalled.map(describeShell)
  console.log(
    JSON.stringify({
      systemMessage: `Sent SIGTERM to ${counted(signalled.length, 'orphaned Claude shell')} burning CPU:\n${lines.join('\n')}`
    })
  )
}

if (realpathSync(process.argv[1] ?? '.') === import.meta.filename) await main()
