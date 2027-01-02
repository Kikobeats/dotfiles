import task from 'tasuku'
import $ from 'tinyspawn'
import * as os from 'os'
import { installClaudeMd } from './claude-md.mjs'
import { installLinkedSkills } from './linked-skills.mjs'
import { installMods } from './mods.mjs'
import { installHooks } from './hooks.mjs'
import { installGrokConfig } from './grok.mjs'
import { installPstackPlugin } from './pstack.mjs'
import { installOrcaSkills } from './orca.mjs'
import { groupSkills, removeSkillGroups } from './skill-groups.mjs'
import { SKILLS } from './sources.mjs'
import { installSkill } from './install-skill.mjs'
import { lockSkills } from './skills-lock.mjs'

const concurrency = Math.max(1, Math.floor(os.cpus().length / 2))

lockSkills()

await task('Installing global CLAUDE.md', installClaudeMd)

await task('Installing Claude Code hooks', installHooks)

await task('Enabling Grok Cursor hooks', installGrokConfig)

await task('Installing pstack plugin', installPstackPlugin)

await task('Removing all existing skills', async () => {
  await removeSkillGroups()
  await $('npx -y skills remove --all --global --yes')
})

await task('Linking local skills', installLinkedSkills)

await task('Installing Orca skills', installOrcaSkills)

await task('Installing Claude Code mods', installMods)

const results = await task.group(
  task =>
    SKILLS.map(skill =>
      task(`Installing ${skill}`, async ({ setWarning }) => {
        try {
          await installSkill(skill)
          return { skill, failed: false }
        } catch (error) {
          setWarning(error)
          return { skill, failed: true }
        }
      })
    ),
  { concurrency }
)

await task('Grouping skills by origin', async ({ setOutput, setWarning }) => {
  const { grouped, missing, conflicts, unnamed } = await groupSkills(SKILLS)
  setOutput(`${grouped} skills grouped`)
  const warnings = [
    missing.length > 0 && `not installed: ${missing.join(', ')}`,
    conflicts.length > 0 && `path in use, not linked: ${conflicts.join(', ')}`,
    unnamed.length > 0 && `name in SKILL.md not updated: ${unnamed.join(', ')}`
  ].filter(Boolean)
  if (warnings.length > 0) setWarning(warnings.join('; '))
})

const failed = results
  .map(result => result.result)
  .filter(result => result.failed)
  .map(result => result.skill)

if (failed.length > 0) {
  await task('Installation summary', async ({ setWarning, setOutput }) => {
    setWarning(
      `Installed ${SKILLS.length - failed.length}/${SKILLS.length} skills`
    )
    setOutput(`Failures: ${failed.length}`)
  })

  for (const skill of failed) {
    console.log(`  - ${skill}`)
  }
} else {
  await task('Installation summary', async ({ setOutput }) => {
    setOutput(`Installed ${SKILLS.length}/${SKILLS.length} skills`)
  })
}
