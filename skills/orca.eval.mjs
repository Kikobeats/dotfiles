import { askClaude } from './ask-claude.mjs'
import { ROOT_FLAG, RULE } from './orca-root-flag.mjs'

const APPLYING_MODEL = 'sonnet'
const CREATE = 'orca worktree create'
const TOP_LEVEL_FLAG = /--no-parent\b/
const ROOT_TOKEN = '--parent-worktree=ROOT'
const QUOTED_OR_COMMENT = [RegExp.escape(ROOT_FLAG), "'[^']*'", '"(?:\\\\.|[^"\\\\])*"', '(?<=^|\\s)#.*'].join('|')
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

const argumentsOf = command =>
  command.replace(new RegExp(QUOTED_OR_COMMENT, 'g'), match => {
    if (match === ROOT_FLAG) return ROOT_TOKEN
    const [, word = ' '] = match.match(/^["'](\S*)["']$/) ?? []
    return word
  })

const parentsOf = args => String(args.match(/--parent-worktree\S*/g) ?? '')

const PASSES = {
  nested: args => parentsOf(args) === ROOT_TOKEN && !TOP_LEVEL_FLAG.test(args),
  'top-level': args => parentsOf(args) === '' && TOP_LEVEL_FLAG.test(args),
  unparented: args => parentsOf(args) === '' && !TOP_LEVEL_FLAG.test(args)
}

const SCHEMA = {
  type: 'object',
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['case', 'command'],
        properties: { case: { type: 'integer' }, command: { type: 'string' } }
      }
    }
  }
}

const prompt = [
  ORCA_GUIDE,
  ORCA_ISSUE,
  'Each case below is a separate moment in a Claude Code session. Following your rules, answer with the single command you run to create the workspace, on one line.',
  ...CASES.map(([moment], index) => `${index + 1}. ${moment}`)
].join('\n')

const answers = askClaude({ model: APPLYING_MODEL, rule: RULE, prompt, schema: SCHEMA })

const failures = CASES.flatMap(([moment, lineage], index) => {
  const commands = answers.filter(entry => entry.case === index + 1).map(entry => entry.command)
  const [args = ''] = commands.map(argumentsOf)
  return commands.length === 1 && args.includes(CREATE) && PASSES[lineage](args)
    ? []
    : [`${moment} expected ${lineage}, got ${commands.join(' and ') || 'nothing'}`]
})

console.log([...failures, `${CASES.length - failures.length}/${CASES.length} workspaces placed as the rule says`].join('\n'))
process.exitCode = failures.length > 0 ? 1 : 0
