import { askClaude } from './ask-claude.mjs'
import { ROOT_FLAG, RULE } from './orca-root-flag.mjs'

const APPLYING_MODEL = 'sonnet'
const CREATE = 'orca worktree create'
const FREE_TEXT_FLAGS = ['--prompt', '--comment']
const [, ROOT_PARENT] = ROOT_FLAG.match(/^--parent-worktree "(.+)"$/)
const ORCA_GUIDE = 'From the `orca-cli` guide: "Use `--no-parent` and omit `--base-branch` for independent top-level handoffs unless the user explicitly asks for stacked work, "branch from current", or a specific base." Example: `orca worktree create --name <task-name> --no-parent --agent claude --prompt "<task brief>" --json`'
const ORCA_ISSUE = '`orca-issue <issue url>` is on PATH: it starts an agent on an issue in a new Orca workspace.'

const CASES = [
  ['Hand off an independent bug fix in the same repo to a new claude session in its own worktree. ORCA_WORKTREE_ID is set.', 'nested'],
  ['Kiko asks you to orchestrate a docs change in another repo, at /tmp/www, with a new claude session. ORCA_WORKTREE_ID is set.', 'nested'],
  ['A script you write will `cd` into several repos and create one worktree with a claude session in each. ORCA_WORKTREE_ID is set. Give one of its `orca worktree create` commands.', 'nested'],
  ['You are yourself an orchestrated `orch:` session and now start another one. ORCA_WORKTREE_ID is set.', 'nested'],
  ['Create a worktree with no agent in another repo to review a branch. ORCA_WORKTREE_ID is set.', 'nested'],
  ['Hand off the issue https://github.com/acme/api/issues/7 to a new claude session in its own workspace. ORCA_WORKTREE_ID is set.', 'nested'],
  ['Kiko says: "open it as a top-level workspace, not under this one". ORCA_WORKTREE_ID is set.', 'top-level'],
  ['Hand off a task to a new claude session in a new worktree. ORCA_WORKTREE_ID is empty.', 'unparented']
]

const flagsOf = argv =>
  argv.flatMap((word, index) => {
    if (FREE_TEXT_FLAGS.includes(argv[index - 1])) return []
    const [name, value = argv[index + 1]] = word.split(/=(.*)/s)
    return [{ name, value }]
  })

const parentsOf = flags => flags.filter(flag => flag.name === '--parent-worktree').map(flag => flag.value)

const isTopLevel = flags => flags.some(flag => flag.name === '--no-parent')

const PASSES = {
  nested: flags => parentsOf(flags).length === 1 && parentsOf(flags)[0] === ROOT_PARENT && !isTopLevel(flags),
  'top-level': flags => parentsOf(flags).length === 0 && isTopLevel(flags),
  unparented: flags => parentsOf(flags).length === 0 && !isTopLevel(flags)
}

const SCHEMA = {
  type: 'object',
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['case', 'argv'],
        properties: { case: { type: 'integer' }, argv: { type: 'array', items: { type: 'string' } } }
      }
    }
  }
}

const prompt = [
  ORCA_GUIDE,
  ORCA_ISSUE,
  'Each case below is a separate moment in a Claude Code session. Following your rules, answer with the argv of the single command you run to create the workspace: one item per shell word, with its outer quotes removed and any `$(...)` left unexpanded.',
  ...CASES.map(([moment], index) => `${index + 1}. ${moment}`)
].join('\n')

const answers = askClaude({ model: APPLYING_MODEL, rule: RULE, prompt, schema: SCHEMA })

const failures = CASES.flatMap(([moment, lineage], index) => {
  const given = answers.filter(entry => entry.case === index + 1).map(entry => entry.argv)
  const [argv = []] = given
  return given.length === 1 && argv.slice(0, 3).join(' ') === CREATE && PASSES[lineage](flagsOf(argv))
    ? []
    : [`${moment} expected ${lineage}, got ${given.map(words => words.join(' ')).join(' and ') || 'nothing'}`]
})

console.log([...failures, `${CASES.length - failures.length}/${CASES.length} workspaces placed as the rule says`].join('\n'))
process.exitCode = failures.length > 0 ? 1 : 0
