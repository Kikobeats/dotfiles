import * as os from 'os'
import { promises as fs } from 'fs'
import { join } from 'path'

const HOME = os.homedir()
const CLAUDE_SKILLS_DIR = join(HOME, '.claude', 'skills')
const AGENTS_SKILLS_DIR = join(HOME, '.agents', 'skills')
const INSTALLED_SKILLS_DIR = join(HOME, '.config', 'claude-md', 'skills')

// Symlinked after `skills remove --all` so the wipe never takes them out:
// skills that ship with Cursor and have no Claude Code equivalent, and
// skills that live in this repo.
export const SKILLS = [
  { name: 'autopilot', source: join(HOME, '.cursor', 'skills-cursor', 'autopilot'), dirs: [CLAUDE_SKILLS_DIR] },
  {
    name: 'review-angles',
    source: join(INSTALLED_SKILLS_DIR, 'review-angles'),
    copyFrom: join(import.meta.dirname, 'review-angles'),
    dirs: [CLAUDE_SKILLS_DIR, AGENTS_SKILLS_DIR]
  }
]

export const copySkill = async ({ source, copyFrom }) => {
  if (!copyFrom) return
  await fs.rm(source, { recursive: true, force: true })
  await fs.cp(copyFrom, source, { recursive: true })
}

export const RETIRED = ['review', 'open-pr', 'review-claude', 'review-grok', 'fork-tab']

const homePath = path => path.replace(HOME, '~')

export const linkSkill = async ({ name, source }, dir = CLAUDE_SKILLS_DIR) => {
  const dest = join(dir, name)
  if (!(await fs.stat(source).catch(() => null))) return null
  const existing = await fs.lstat(dest).catch(() => null)
  // back up a real directory before replacing it; symlinks are disposable
  let backedUp = false
  if (existing && !existing.isSymbolicLink()) {
    await fs.rename(dest, `${dest}.bak`)
    backedUp = true
  } else if (existing) {
    await fs.rm(dest)
  }
  await fs.symlink(source, dest)
  return { dest, backedUp }
}

export const unlinkRetired = async (name, dir = CLAUDE_SKILLS_DIR) => {
  const dest = join(dir, name)
  const existing = await fs.lstat(dest).catch(() => null)
  if (!existing?.isSymbolicLink()) return null
  await fs.rm(dest)
  return dest
}

export const installLinkedSkills = async ({
  task: nest,
  skills = SKILLS,
  claudeDir = CLAUDE_SKILLS_DIR
} = {}) => {
  const step = nest
    ? (title, fn) => nest(title, fn)
    : async (title, fn) => {
        console.log(`• ${title}`)
        await fn({ setOutput: message => console.log(`  → ${message}`) })
      }

  await fs.mkdir(claudeDir, { recursive: true })

  for (const name of RETIRED) {
    const dest = await unlinkRetired(name, claudeDir)
    if (dest) await step(`Unlink ${homePath(dest)}`, async ({ setOutput }) => setOutput('retired'))
  }

  for (const skill of skills) {
    await copySkill(skill)
    for (const dir of skill.dirs) {
      await step(`Link ${homePath(join(dir, skill.name))}`, async ({ setOutput }) => {
        await fs.mkdir(dir, { recursive: true })
        const result = await linkSkill(skill, dir)
        if (!result) {
          return setOutput(`skipped, no ${homePath(skill.source)}`)
        }
        const { dest, backedUp } = result
        setOutput(
          backedUp
            ? `backed up ${homePath(dest)}.bak → ${homePath(skill.source)}`
            : homePath(skill.source)
        )
      })
    }
  }
}
