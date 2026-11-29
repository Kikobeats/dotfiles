import * as os from 'os'
import { promises as fs } from 'fs'
import { basename, dirname, join, relative, resolve, sep } from 'path'

const HOME = os.homedir()
const DIRS = {
  claudeDir: join(HOME, '.claude', 'skills'),
  groupsDir: join(HOME, '.claude', 'skill-groups'),
  cursorDir: join(HOME, '.cursor', 'skills'),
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
  return PREFIX_BY_ORIGIN[origin] ?? origin.replace(/[^a-z0-9]+/g, '-')
}

export const prefixedName = (prefix, name) => `${prefix}-${name}`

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

const linkTarget = async path => {
  const link = await fs.readlink(path).catch(() => null)
  return link === null ? null : resolve(dirname(path), link)
}

const removeLinkTo = async (path, target) => {
  if ((await linkTarget(path)) === target) await fs.rm(path)
}

const removeLinksInto = async (dir, targetDir) => {
  const names = await readNames(dir)
  await Promise.all(names.map(name => removeLinkTo(join(dir, name), join(targetDir, name))))
}

const groupedSkillPath = (groupsDir, prefix, name) => join(groupsDir, prefix, 'skills', name)

const removePrefixedLinks = async (dir, groupsDir) => {
  for (const linkName of await readNames(dir)) {
    const path = join(dir, linkName)
    const target = await linkTarget(path)
    if (target === null) continue
    const [prefix, , name] = relative(groupsDir, target).split(sep)
    const isGenerated =
      name !== undefined &&
      target === groupedSkillPath(groupsDir, prefix, name) &&
      linkName === prefixedName(prefix, name)
    if (isGenerated) await fs.rm(path)
  }
}

const linkPrefixed = async (dir, { prefix, name }, groupsDir) => {
  const dest = join(dir, prefixedName(prefix, name))
  const isFree = !(await exists(dest))
  if (isFree) await fs.symlink(groupedSkillPath(groupsDir, prefix, name), dest)
  return { dest, isFree }
}

// A prefixed name can only equal a longer bare name. That skill goes first, so
// its bare link is gone by then, or stays because its own link was not made.
const longestNameFirst = skills => skills.toSorted((a, b) => b.name.length - a.name.length)

const removePluginLinks = ({ claudeDir, groupsDir }) => removeLinksInto(claudeDir, groupsDir)

export const removeSkillGroups = async (dirs = DIRS) => {
  await fs.mkdir(dirs.cursorDir, { recursive: true })
  await removePluginLinks(dirs)
  await removePrefixedLinks(dirs.claudeDir, dirs.groupsDir)
  await removePrefixedLinks(dirs.cursorDir, dirs.groupsDir)
}

const writeGroup = async (prefix, names, { groupsDir, agentsDir }) => {
  const skillsDir = join(groupsDir, prefix, 'skills')
  await fs.mkdir(skillsDir, { recursive: true })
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
  return { linked, conflicts }
}

export const groupSkills = async (specs, dirs = DIRS) => {
  const { claudeDir, cursorDir, groupsDir, agentsDir } = dirs
  const installed = new Set(await readNames(agentsDir))
  const result = { grouped: 0, missing: [], conflicts: [] }
  const skills = []

  await removeSkillGroups(dirs)

  for (const [prefix, names] of groupByPrefix(specs)) {
    const available = names.filter(name => installed.has(name))
    result.missing.push(...names.filter(name => !installed.has(name)))
    if (available.length === 0) continue

    const { linked, conflicts } = await writeGroup(prefix, available, dirs)
    skills.push(...linked.map(name => ({ prefix, name })))
    result.conflicts.push(...conflicts)
  }

  for (const skill of longestNameFirst(skills)) {
    const claude = await linkPrefixed(claudeDir, skill, groupsDir)
    const cursor = await linkPrefixed(cursorDir, skill, groupsDir)
    if (claude.isFree) {
      await removeLinkTo(join(claudeDir, skill.name), join(agentsDir, skill.name))
      result.grouped += 1
    }
    result.conflicts.push(...[claude, cursor].filter(link => !link.isFree).map(link => link.dest))
  }

  return result
}
