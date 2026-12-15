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

const SKILLS = [
  'https://github.com/addyosmani/agent-skills --skill code-review-and-quality --skill code-simplification',
  'https://github.com/anthropics/skills --skill frontend-design --skill internal-comms',
  'https://github.com/caldoai/skills --skill untangle-codebase',
  'https://github.com/cathrynlavery/diagram-design --skill diagram-design',
  'https://github.com/coreyhaines31/marketingskills --skill ai-seo --skill copywriting --skill schema --skill seo-audit --skill copy-editing',
  'https://github.com/datadog-labs/agent-skills --skill dd-pup --skill dd-monitors --skill dd-logs --full-depth',
  'https://github.com/dietrichgebert/ponytail --skill ponytail --skill ponytail-review',
  'https://github.com/emilkowalski/skill --skill emil-design-eng --skill review-animations --skill improve-animations --skill find-animation-opportunities --skill animation-vocabulary --skill apple-design',
  'https://github.com/every-app/open-seo/tree/main/plugins/openseo/skills --skill seo-project-setup --skill seo-coach --skill ai-visibility-audit --skill ai-prompt-research --skill keyword-research --skill keyword-clustering --skill competitive-landscape --skill competitor-analysis --skill local-seo --skill link-prospecting --skill seo-report',
  'https://github.com/ibelick/skills --skill fixing-metadata',
  'https://github.com/jakubantalik/transitions.dev --skill transitions-dev',
  'https://github.com/jakubkrehel/skills --skill better-typography --skill better-colors --skill better-accessibility --skill better-layout --skill better-writing',
  'https://github.com/juliusbrussee/caveman --skill caveman-commit --skill caveman-stats --skill caveman',
  'https://github.com/Leonxlnx/taste-skill --skill design-taste-frontend',
  'https://github.com/mcollina/skills --skill node',
  `${os.homedir()}/Projects/microlink/marketing/blog-style --skill write-blog-post`,
  'https://github.com/microlinkhq/skills --skill loop-review --skill resolve-issues --skill create-local-skill --skill nodejs-performance --skill use-pnpm --skill run-skill --skill difftool --skill seo-link-building --skill weekly-summary --skill teardown',
  'https://github.com/nextlevelbuilder/ui-ux-pro-max-skill --skill ui-ux-pro-max',
  'https://github.com/remotion-dev/skills --skill remotion-best-practices',
  'https://github.com/steipete/agent-scripts --skill skill-cleaner',
  'https://github.com/upstash/skills --skill redis-best-practices',
  'https://github.com/vercel-labs/agent-browser --skill agent-browser',
  'https://github.com/vercel-labs/agent-skills --skill vercel-react-best-practices',
  'https://github.com/wheresryan22/anatomy --skill anatomy',
  'https://github.com/wshobson/agents --skill wcag-audit-patterns',
  'https://specification.website --skill specification-website',
  'https://github.com/typesafe-ai/skills --skill typesafe-ai'
]

const command = agent =>
  `command npx -y skills add ${agent} --agent claude-code --agent codex --agent github-copilot --global --yes`

const concurrency = Math.max(1, Math.floor(os.cpus().length / 2))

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
          await $(command(skill))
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
