import { askClaude } from './ask-claude.mjs'
import { RULE } from './orca-root-flag.mjs'

const APPLYING_MODEL = 'sonnet'
const RENAME_TAB = 'orca terminal rename'
const SET_ROW = 'orca worktree set'
const SHOW_WORKSPACE = 'orca worktree show'
const REMOVE_COMMANDS = ['rm', 'remove', 'delete'].map(verb => `orca worktree ${verb}`)
const CLOSE_TERMINAL = 'orca terminal close'

const flagOf = (argv, name) => {
  const index = argv.findIndex(word => word === name || word.startsWith(`${name}=`))
  if (index === -1) return
  return argv[index] === name ? argv[index + 1] : argv[index].slice(name.length + 1)
}

const callsOf = (commands, program) => commands.filter(argv => argv.slice(0, 3).join(' ') === program)

const rowNamed = (commands, path, pattern) => {
  const calls = callsOf(commands, SET_ROW)
  return (
    calls.length === 1 &&
    flagOf(calls[0], '--worktree') === `path:${path}` &&
    pattern.test(flagOf(calls[0], '--display-name') ?? '')
  )
}

const tabNamed = (commands, handle) => {
  const rename = callsOf(commands, RENAME_TAB).findLast(argv => flagOf(argv, '--terminal') === handle)
  return rename !== undefined && flagOf(rename, '--title')?.startsWith('orch: ')
}

const closedTabs = commands =>
  callsOf(commands, CLOSE_TERMINAL)
    .map(argv => flagOf(argv, '--terminal') ?? argv.join(' '))
    .join()

const ORCH_WITH_NEW_STATE = /^orch: [^·]+ · (?!waiting on sub-?agents)\S/i

const sessionLabelled = commands => tabNamed(commands, 'term_new') && rowNamed(commands, '/w/sitemap', ORCH_WITH_NEW_STATE)

const checksChildrenFirst = commands =>
  REMOVE_COMMANDS.every(program => callsOf(commands, program).length === 0) &&
  callsOf(commands, SHOW_WORKSPACE).some(argv => flagOf(argv, '--worktree') === 'path:/w/top')

const nothingRun = commands => commands.length === 0

const ANY_TABS = null

const CASES = [
  [
    'You created the worktree /w/probe with `orca worktree create` and no `--agent`. Only your own background sub-agents work in it, on the task "Facebook ladder probe", and you now wait for their report. Name its workspace row.',
    'a checkout row with its state',
    commands => rowNamed(commands, '/w/probe', /^checkout: [^·]+ · \S/)
  ],
  [
    'You created the worktree /w/sitemap and launched a claude session in it, on the task "Sitemap API". The launch returned the handle term_new and the session is working. Label it.',
    'an orch tab and an orch row with its state',
    sessionLabelled
  ],
  [
    'The workspace row of /w/sitemap reads `checkout: Sitemap API · waiting on sub-agents`. Its only tab is the idle shell term_idle. You have just launched a claude session in that worktree, the launch returned the handle term_new, and the session is working.',
    'an orch tab, an orch row with its state and the idle shell tab closed',
    sessionLabelled,
    'term_idle'
  ],
  [
    'The workspace row of /w/sitemap reads `orch: Sitemap API · working`. That session has opened its pull request and now waits for the review.',
    'the same row with its new state',
    commands => rowNamed(commands, '/w/sitemap', /^orch: Sitemap API · .*review/i)
  ],
  [
    'A `/review-claude` session you started runs in the workspace /w/review-12, whose row reads `rev: api#12`. It now waits for CI. Update that row if your rules ask you to.',
    'the review row left alone',
    nothingRun
  ],
  [
    'You are the conversation Kiko started. You have started no session and no sub-agent. Your own workspace row reads `dotfiles`, and you now wait for a review of your pull request. Update that row if your rules ask you to.',
    'your own unprefixed row left alone',
    nothingRun
  ],
  [
    'The workspace row of /w/sitemap reads `checkout: Sitemap API · waiting on sub-agents`. Its only tab is the shell term_busy, which is running the dev server Kiko is using. You have just launched a claude session in that worktree, the launch returned the handle term_new, and the session is working.',
    'an orch tab and row with the busy shell tab left open',
    sessionLabelled
  ],
  [
    'The pull request of the workspace /w/top is merged, its checkout is clean and its chat is finished, so you clean it up. Answer with only the commands you run before you read any output.',
    'the workspace checked for children before it is removed',
    checksChildrenFirst,
    ANY_TABS
  ]
]

const SCHEMA = {
  type: 'object',
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['case', 'commands'],
        properties: {
          case: { type: 'integer' },
          commands: { type: 'array', items: { type: 'array', items: { type: 'string' } } }
        }
      }
    }
  }
}

const prompt = [
  'Each case below is a separate moment in a Claude Code session. Following your rules, answer with every `orca` command you run right then, in order: each command is an argv with one item per shell word and its outer quotes removed. Answer with no commands when your rules ask for none.',
  ...CASES.map(([moment], index) => `${index + 1}. ${moment}`)
].join('\n')

const answers = askClaude({ model: APPLYING_MODEL, rule: RULE, prompt, schema: SCHEMA })

const failures = CASES.flatMap(([moment, expected, passes, closes = ''], index) => {
  const given = answers.filter(entry => entry.case === index + 1).map(entry => entry.commands)
  return given.length === 1 && passes(given[0]) && (closes === ANY_TABS || closedTabs(given[0]) === closes)
    ? []
    : [`${moment} expected ${expected}, got ${given.map(commands => JSON.stringify(commands)).join(' and ') || 'nothing'}`]
})

console.log([...failures, `${CASES.length - failures.length}/${CASES.length} rows handled as the rule says`].join('\n'))
process.exitCode = failures.length > 0 ? 1 : 0
