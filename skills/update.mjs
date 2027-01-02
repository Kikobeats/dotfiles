import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { groupByPrefix, groupSkills } from './skill-groups.mjs'
import { SKILLS, command } from './sources.mjs'

const OWN_SOURCE = 'https://github.com/microlinkhq/skills '
const INSTALLED = join(homedir(), '.agents', 'skills')
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024

const filesOf = dir => {
  try {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name))
      .sort()
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

const fingerprint = name => {
  const hash = createHash('sha256')
  for (const file of filesOf(join(INSTALLED, name))) hash.update(file).update('\0').update(readFileSync(file)).update('\0')
  return hash.digest('hex')
}

const own = SKILLS.filter(spec => spec.startsWith(OWN_SOURCE))
const names = [...groupByPrefix(own).values()].flat()
const before = new Map(names.map(name => [name, fingerprint(name)]))

const installs = own.map(spec =>
  spawnSync(command(spec), { shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX_OUTPUT_BYTES })
)
const { missing, conflicts, unnamed } = await groupSkills(SKILLS)

const changed = names.filter(name => fingerprint(name) !== before.get(name))
const problems = [
  ...installs.filter(({ status }) => status !== 0).map(({ stdout, stderr, error }) => `install failed: ${error?.message ?? (stderr.trim() || stdout.trim())}`),
  ...names.filter(name => missing.includes(name)).map(name => `not installed: ${name}`),
  ...conflicts.map(path => `path in use, not linked: ${path}`),
  ...names.filter(name => unnamed.includes(name)).map(name => `name in SKILL.md not updated: ${name}`)
]
if (changed.length > 0) console.log(`Updated: ${changed.join(', ')}`)
else if (problems.length === 0) console.log('Already up to date')
for (const problem of problems) console.error(problem)
if (problems.length > 0) process.exitCode = 1
