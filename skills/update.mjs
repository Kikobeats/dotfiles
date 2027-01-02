import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { groupByPrefix, groupSkills, prefixedName } from './skill-groups.mjs'
import { lockSkills } from './skills-lock.mjs'
import { SKILLS, command } from './sources.mjs'

const OWN_SOURCE = 'https://github.com/microlinkhq/skills '
const INSTALLED = join(homedir(), '.agents', 'skills')
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024
const REDRAWN_TEXT = /[^\n]*\x1b\[J/g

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
  for (const file of filesOf(join(INSTALLED, name))) {
    hash.update(`${file}\0${statSync(file).mode}\0`).update(readFileSync(file)).update('\0')
  }
  return hash.digest('hex')
}

const writtenAt = name => statSync(join(INSTALLED, name), { bigint: true, throwIfNoEntry: false })?.mtimeNs

const readable = output => stripVTControlCharacters(output.replace(REDRAWN_TEXT, '')).trim()

const failureOf = ({ stdout, stderr, error }) => error?.message ?? [stderr, stdout].map(readable).filter(Boolean).join('\n')

lockSkills()
const own = SKILLS.filter(spec => spec.startsWith(OWN_SOURCE))
const groups = [...groupByPrefix(own)]
const names = groups.flatMap(([, skills]) => skills)
const linkNames = new Set(groups.flatMap(([prefix, skills]) => skills.flatMap(name => [name, prefixedName(prefix, name)])))
const before = new Map(names.map(name => [name, fingerprint(name)]))

const writtenBefore = new Map(names.map(name => [name, writtenAt(name)]))

const installs = own.map(spec =>
  spawnSync(command(spec), { shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX_OUTPUT_BYTES })
)
const stale = names.filter(name => writtenAt(name) === writtenBefore.get(name))
const { conflicts, unnamed } = await groupSkills(SKILLS)

const changed = names.filter(name => fingerprint(name) !== before.get(name))
const problems = [
  ...installs.filter(({ status }) => status !== 0).map(install => `install failed: ${failureOf(install)}`),
  ...stale.map(name => `not installed: ${name}`),
  ...conflicts.filter(path => linkNames.has(basename(path))).map(path => `path in use, not linked: ${path}`),
  ...names.filter(name => unnamed.includes(name)).map(name => `name in SKILL.md not updated: ${name}`)
]
if (changed.length > 0) console.log(`Updated: ${changed.join(', ')}`)
else if (problems.length === 0) console.log('Already up to date')
for (const problem of problems) console.error(problem)
if (problems.length > 0) process.exitCode = 1
