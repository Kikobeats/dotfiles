import * as os from 'os'
import { promises as fs } from 'fs'
import { basename, dirname, join, relative, resolve, sep } from 'path'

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

const PERMISSION_BITS = 0o7777
const BYTE_ENCODING = 'latin1'
const UTF8_BOM = /(?:\xEF\xBB\xBF)?/
const NAME_LINE_START = /---\r?\nname: (["']?)/
const NAME_LINE_END = /\2(?:[ \t]+#.*)?\r?\n(?=---|[\w-]+:)/
const OTHER_FIELDS = /(?:(?!["']?name["']?[ \t]*:|[ \t]*---).*\r?\n)*/
const CLOSING_LINE = /---[ \t]*\r?(?:\n|$)/
const FRONTMATTER_NAME = new RegExp(
  `^(${UTF8_BOM.source}${NAME_LINE_START.source})([\\w-]+)` +
    `(?=${NAME_LINE_END.source}${OTHER_FIELDS.source}${CLOSING_LINE.source})`
)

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

const linkTarget = async path => {
  const link = await fs.readlink(path).catch(() => null)
  return link === null ? null : resolve(dirname(path), link)
}

const removeLinkTo = async (path, target) => {
  if ((await linkTarget(path)) === target) await fs.rm(path, { force: true })
}

const ensureLink = async (path, target) => {
  try {
    await fs.symlink(target, path)
    return true
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    return (await linkTarget(path)) === target
  }
}

const removeLinksInto = async (dir, targetDir, kept = []) => {
  const names = (await readNames(dir)).filter(name => !kept.includes(name))
  await Promise.all(names.map(name => removeLinkTo(join(dir, name), join(targetDir, name))))
}

const groupedSkillPath = (groupsDir, prefix, name) => join(groupsDir, prefix, 'skills', name)

const removePrefixedLinks = async (dir, groupsDir, kept = new Set()) => {
  for (const linkName of await readNames(dir)) {
    const path = join(dir, linkName)
    const target = await linkTarget(path)
    if (target === null) continue
    const [prefix, , name] = relative(groupsDir, target).split(sep)
    const isGenerated =
      name !== undefined &&
      target === groupedSkillPath(groupsDir, prefix, name) &&
      linkName === prefixedName(prefix, name)
    if (isGenerated && !kept.has(linkName)) await fs.rm(path, { force: true })
  }
}

const linkPrefixed = async (dir, { prefix, name }, groupsDir) => {
  const dest = join(dir, prefixedName(prefix, name))
  const isLinked = await ensureLink(dest, groupedSkillPath(groupsDir, prefix, name))
  return { dest, isLinked }
}

const replaceFile = async (path, content, mode) => {
  const temporary = `${path}.${process.pid}.tmp`
  const file = await fs.open(temporary, 'wx', mode)
  try {
    try {
      await file.writeFile(content, BYTE_ENCODING)
      await file.chmod(mode & PERMISSION_BITS)
    } finally {
      await file.close()
    }
    await fs.rename(temporary, path)
  } catch (error) {
    await fs.rm(temporary, { force: true })
    throw error
  }
}

const isNameOf = (folder, name) => name === folder || name.endsWith(`-${folder}`)

const writeSkillName = async (agentsDir, folder, name) => {
  const dir = join(agentsDir, folder)
  const path = join(dir, 'SKILL.md')
  const [folderStats, fileStats] = await Promise.all([fs.lstat(dir), fs.lstat(path)])
  if (!folderStats.isDirectory() || !fileStats.isFile()) return false
  const content = await fs.readFile(path, BYTE_ENCODING)
  const [match, beforeName, , current] = content.match(FRONTMATTER_NAME) ?? []
  if (match === undefined || !isNameOf(folder, current)) return false
  if (current !== name) await replaceFile(path, beforeName + name + content.slice(match.length), fileStats.mode)
  return true
}

// A prefixed name can only equal a longer bare name. That skill goes first, so
// its bare link is gone by then, or stays because its own link was not made.
const longestNameFirst = skills => skills.toSorted((a, b) => b.name.length - a.name.length)

const removePluginLinks = ({ claudeDir, groupsDir }) => removeLinksInto(claudeDir, groupsDir)

export const removeSkillGroups = async (dirs = DIRS) => {
  await removePluginLinks(dirs)
  await removePrefixedLinks(dirs.claudeDir, dirs.groupsDir)
}

const writeGroup = async (prefix, names, { groupsDir, agentsDir }) => {
  const skillsDir = join(groupsDir, prefix, 'skills')
  await fs.mkdir(skillsDir, { recursive: true })
  await removeLinksInto(skillsDir, agentsDir, names)
  const linked = []
  const conflicts = []
  for (const name of names) {
    const dest = join(skillsDir, name)
    if (await ensureLink(dest, join(agentsDir, name))) linked.push(name)
    else conflicts.push(dest)
  }
  return { linked, conflicts }
}

export const groupSkills = async (specs, dirs = DIRS) => {
  const { claudeDir, groupsDir, agentsDir } = dirs
  const installed = new Set(await readNames(agentsDir))
  const result = { grouped: 0, missing: [], conflicts: [], unnamed: [] }
  const skills = []
  const skillNames = new Map()

  await removePluginLinks(dirs)

  for (const [prefix, names] of groupByPrefix(specs)) {
    const available = names.filter(name => installed.has(name))
    result.missing.push(...names.filter(name => !installed.has(name)))
    if (available.length === 0) continue

    for (const name of available) skillNames.set(name, name)
    const { linked, conflicts } = await writeGroup(prefix, available, dirs)
    skills.push(...linked.map(name => ({ prefix, name })))
    result.conflicts.push(...conflicts)
  }

  const kept = new Set(skills.map(({ prefix, name }) => prefixedName(prefix, name)))
  await removePrefixedLinks(claudeDir, groupsDir, kept)

  for (const skill of longestNameFirst(skills)) {
    const { dest, isLinked } = await linkPrefixed(claudeDir, skill, groupsDir)
    if (isLinked) {
      await removeLinkTo(join(claudeDir, skill.name), join(agentsDir, skill.name))
      skillNames.set(skill.name, prefixedName(skill.prefix, skill.name))
      result.grouped += 1
    } else {
      result.conflicts.push(dest)
    }
  }

  for (const [folder, name] of skillNames) {
    const isNamed = await writeSkillName(agentsDir, folder, name).catch(() => false)
    if (!isNamed) result.unnamed.push(folder)
  }

  return result
}
