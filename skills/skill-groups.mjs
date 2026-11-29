import * as os from 'os'
import { promises as fs } from 'fs'
import { basename, dirname, join, resolve } from 'path'

const HOME = os.homedir()
const DIRS = {
  claudeDir: join(HOME, '.claude', 'skills'),
  groupsDir: join(HOME, '.claude', 'skill-groups'),
  agentsDir: join(HOME, '.agents', 'skills')
}

const PREFIX_BY_ORIGIN = {
  'blog-style': 'microlink',
  'datadog-labs': 'datadog',
  'every-app': 'openseo',
  microlinkhq: 'microlink',
  'remotion-dev': 'remotion',
  'specification.website': 'specification',
  'vercel-labs': 'vercel'
}

const originOf = source => {
  if (!URL.canParse(source)) return basename(source)
  const { hostname, pathname } = new URL(source)
  return pathname.split('/')[1] || hostname
}

export const prefixOf = source => {
  const origin = originOf(source).toLowerCase()
  return PREFIX_BY_ORIGIN[origin] ?? origin
}

export const groupByPrefix = specs => {
  const groups = new Map()
  for (const spec of specs) {
    const prefix = prefixOf(spec.split(' ')[0])
    const names = [...spec.matchAll(/--skill (\S+)/g)].map(match => match[1])
    groups.set(prefix, [...(groups.get(prefix) ?? []), ...names])
  }
  return groups
}

const readNames = dir =>
  fs.readdir(dir).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })

const exists = path => fs.lstat(path).then(() => true, () => false)

const removeLinkTo = async (path, target) => {
  const link = await fs.readlink(path).catch(() => null)
  if (link !== null && resolve(dirname(path), link) === target) await fs.rm(path)
}

const removeLinksInto = async (dir, targetDir) => {
  const names = await readNames(dir)
  await Promise.all(names.map(name => removeLinkTo(join(dir, name), join(targetDir, name))))
}

export const removeSkillGroups = ({ claudeDir, groupsDir } = DIRS) =>
  removeLinksInto(claudeDir, groupsDir)

const writeGroup = async (prefix, names, { groupsDir, agentsDir }) => {
  const groupDir = join(groupsDir, prefix)
  const skillsDir = join(groupDir, 'skills')
  const manifestDir = join(groupDir, '.claude-plugin')
  await fs.mkdir(skillsDir, { recursive: true })
  await fs.mkdir(manifestDir, { recursive: true })
  await fs.writeFile(
    join(manifestDir, 'plugin.json'),
    JSON.stringify({ name: prefix, version: '1.0.0', description: `Skills from ${prefix}` })
  )
  await removeLinksInto(skillsDir, agentsDir)
  const linked = []
  const conflicts = []
  for (const name of names) {
    const dest = join(skillsDir, name)
    if (await exists(dest)) {
      conflicts.push(dest)
      continue
    }
    await fs.symlink(join(agentsDir, name), dest)
    linked.push(name)
  }
  return { groupDir, linked, conflicts }
}

export const groupSkills = async (specs, dirs = DIRS) => {
  const { claudeDir, agentsDir } = dirs
  const installed = new Set(await readNames(agentsDir))
  const result = { grouped: 0, missing: [], conflicts: [] }

  await removeSkillGroups(dirs)

  for (const [prefix, names] of groupByPrefix(specs)) {
    const available = names.filter(name => installed.has(name))
    result.missing.push(...names.filter(name => !installed.has(name)))
    if (available.length === 0) continue

    const dest = join(claudeDir, prefix)
    await removeLinkTo(dest, join(agentsDir, prefix))
    if (await exists(dest)) {
      result.conflicts.push(dest)
      continue
    }

    const { groupDir, linked, conflicts } = await writeGroup(prefix, available, dirs)
    await fs.symlink(groupDir, dest)
    await Promise.all(
      linked.map(name => removeLinkTo(join(claudeDir, name), join(agentsDir, name)))
    )
    result.grouped += linked.length
    result.conflicts.push(...conflicts)
  }

  return result
}
