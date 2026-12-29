import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, test } from 'claude-code/testing'

import { COMMANDS, couldNotRun, launchedTabs } from './hooks/register'

type Reply = { exitCode?: number; stdout?: string; stderr?: string }

const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } } as const
const HOSTILE = `don't touch "src"; $(printf PROBE) \`id\` $HOME & --web`
const SESSION = '11111111-2222-4333-8444-555555555555'
const PR_URL = 'https://github.com/a/b/pull/1?tab=files&x=$(id)'

const run = ($: Engine, command: string, args = '') => $.command.run({ command, args, ...TYPED })

const stubNode = (on: On, reply: Reply | 'missing' = {}) => {
  const ran: string[][] = []
  on('session.id', () => ({ value: SESSION }))
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    if (reply === 'missing') return { deny: 'spawn node ENOENT' }
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false, ...reply } }
  })
  return ran
}

const scriptOf = (argv: string[]) => argv[1]?.replace(/^.*\/scripts\//, 'scripts/')

describe('orca tabs', () => {
  test('a name taken by another command keeps the other commands registered', async ($, on) => {
    const registered: string[] = []
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('command.register', (_, e) => {
      if (e.name === 'fork-tab') return { deny: "it is the user's /fork-tab" }
      registered.push(e.name)
      return { value: { command: e.name } }
    })
    await $.session.start({ cwd: '/repo', surface: null, isInteractive: false })
    expect(registered.sort()).toEqual(['chat-id', 'review-claude', 'review-gemini', 'review-grok'])
  })

  test('each command answers for the person alone, so the model never runs', async ($, on) => {
    stubNode(on, { stdout: 'Started.\n' })
    for (const { name } of COMMANDS) {
      const answer = await run($, name)
      expect(answer.isTextDisplayOnly).toBe(true)
      expect(answer.context ?? []).toEqual([])
      expect(answer.text).toBe('Started.')
    }
  })

  test('/fork-tab hands the session id and the prompt to its script as plain arguments', async ($, on) => {
    const ran = stubNode(on, { stdout: 'Forked.\n' })
    await run($, 'fork-tab', `  ${HOSTILE}  `)
    await run($, 'fork-tab')
    expect(ran.map(argv => argv[0])).toEqual(['node', 'node'])
    expect(ran.map(scriptOf)).toEqual(['scripts/fork-tab/start.mjs', 'scripts/fork-tab/start.mjs'])
    expect(ran.map(argv => argv.slice(2))).toEqual([
      ['--session', SESSION, `--prompt=${HOSTILE}`],
      ['--session', SESSION, '--prompt=']
    ])
  })

  test('each review command hands the target to its own agent script as typed', async ($, on) => {
    const ran = stubNode(on, { stdout: 'Started.\n' })
    await run($, 'review-claude', PR_URL)
    await run($, 'review-grok', '2097')
    await run($, 'review-gemini', '2098')
    await run($, 'review-claude')
    expect(ran.map(argv => [scriptOf(argv), ...argv.slice(2)])).toEqual([
      ['scripts/review/claude/start.mjs', `--target=${PR_URL}`],
      ['scripts/review/grok/start.mjs', '--target=2097'],
      ['scripts/review/gemini/start.mjs', '--target=2098'],
      ['scripts/review/claude/start.mjs', '--target=']
    ])
  })

  test('a script that fails shows its own last line and fails the command', async ($, on) => {
    stubNode(on, { exitCode: 1, stdout: 'review: cannot read the pull request: no pull requests found\n' })
    const answer = await run($, 'review-grok')
    expect(answer.text).toBe('review: cannot read the pull request: no pull requests found')
    expect(answer.exitCode).toBe(1)
  })

  test('a script that dies silently or on stderr still says why', async ($, on) => {
    stubNode(on, { exitCode: 1, stderr: 'node:internal/modules\nError: Cannot find module x\n' })
    expect((await run($, 'fork-tab')).text).toBe('Error: Cannot find module x')
  })

  test('a script that says nothing names the command and its exit code', async ($, on) => {
    stubNode(on, { exitCode: 3 })
    const answer = await run($, 'review-claude')
    expect(answer.text).toBe('review-claude: exited with code 3 and said nothing')
    expect(answer.exitCode).toBe(1)
  })

  test('node that cannot start fails on one line', async ($, on) => {
    stubNode(on, 'missing')
    const answer = await run($, 'review-claude')
    expect(answer.text).toMatch(/^review-claude: could not run: /)
    expect(answer.exitCode).toBe(1)
  })
})

describe('/chat-id', () => {
  const stubCopy = (on: On, result: { isCopied: true } | { isCopied: false; reason: 'no-clipboard' }, env: Record<string, string> = {}) => {
    const copied: string[] = []
    on('session.id', () => ({ value: SESSION }))
    on('env.get', (_, e) => ({ value: env[e.name] }))
    on('ui.copy', (_, e) => {
      copied.push(e.text)
      return { value: result }
    })
    return copied
  }

  const REFERENCE = `chat ${SESSION} (transcript: ~/.claude/projects/*/${SESSION}.jsonl)`

  test('copies the id and where its transcript is, for the person alone', async ($, on) => {
    const copied = stubCopy(on, { isCopied: true })
    const answer = await run($, 'chat-id')
    expect(copied).toEqual([REFERENCE])
    expect(answer.text).toBe(`Copied: ${REFERENCE}`)
    expect(answer.isTextDisplayOnly).toBe(true)
    expect(answer.context ?? []).toEqual([])
  })

  test('points at the configured config folder', async ($, on) => {
    const copied = stubCopy(on, { isCopied: true }, { CLAUDE_CONFIG_DIR: '/c' })
    await run($, 'chat-id')
    expect(copied).toEqual([`chat ${SESSION} (transcript: /c/projects/*/${SESSION}.jsonl)`])
  })

  test('reads an empty CLAUDE_CONFIG_DIR as unset', async ($, on) => {
    const copied = stubCopy(on, { isCopied: true }, { CLAUDE_CONFIG_DIR: '' })
    await run($, 'chat-id')
    expect(copied).toEqual([REFERENCE])
  })

  test('a copy that cannot run fails on one line', async ($, on) => {
    on('session.id', () => ({ value: SESSION }))
    on('env.get', () => ({ value: undefined }))
    on('ui.copy', () => ({ deny: 'no copies here' }))
    const answer = await run($, 'chat-id')
    expect(answer.text).toMatch(/^chat-id: could not run: .*no copies here/)
    expect(answer.text).not.toContain('\n')
    expect(answer.exitCode).toBe(1)
  })

  test('a timeout with no message is named by its kind', () => {
    expect(couldNotRun('chat-id', { kind: 'timeout', budget: 1 }).text).toBe('chat-id: could not run: timeout')
  })

  test('shows the reference to select when the clipboard refuses, and fails', async ($, on) => {
    stubCopy(on, { isCopied: false, reason: 'no-clipboard' })
    const answer = await run($, 'chat-id')
    expect(answer.text).toBe(`Not copied (no-clipboard), select it: ${REFERENCE}`)
    expect(answer.exitCode).toBe(1)
  })
})

describe('the parent of a new tab', () => {
  const SELF = 'term_00000000-0000-4000-8000-000000000001'
  const CHILD = 'term_00000000-0000-4000-8000-000000000002'
  const OTHER = 'term_00000000-0000-4000-8000-000000000003'
  const reply = JSON.stringify({ result: { outcome: { handle: CHILD } }, caller: SELF })
  const listed = JSON.stringify({ ok: true, result: { terminals: [{ handle: SELF }, { handle: OTHER }] } })
  const HOME_ENV = { CLAUDE_CONFIG_DIR: '/c', ORCA_TERMINAL_HANDLE: SELF }

  type Ran = { result: unknown; isError?: true; text?: string }
  type Listing = { exitCode?: number; stdout?: string; deny?: string }

  const runBash = async (
    $: Engine,
    on: On,
    { command = 'orca agent launch --agent claude --json', ran = { result: { stdout: reply, stderr: '' } } as Ran, env = HOME_ENV as Record<string, string>, listing = {} as Listing }
  ) => {
    const written: [string, string][] = []
    const conditions: unknown[] = []
    const status: unknown[] = []
    const steps: string[] = []
    on('env.get', (_, e) => {
      steps.push('env')
      return { value: env[e.name] }
    })
    on('process.run', async (_, e) => {
      steps.push(e.argv.join(' '))
      for (let turn = 0; turn < 200; turn++) await null
      steps.push('listed')
      if (listing.deny) return { deny: listing.deny }
      return { value: { exitCode: listing.exitCode ?? 0, stdout: listing.stdout ?? listed, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    })
    on('fs.write', (_, e) => {
      written.push([e.path, e.text])
      conditions.push(e.ifVersion)
      return { value: { isSet: true, version: 1 } }
    })
    on('ui.status', (_, e) => {
      status.push(e)
      return { value: undefined }
    })
    on('tool.run', () => {
      steps.push('bash')
      return ran
    })
    await $.tool.call({ tool: 'Bash', command })
    return { written, conditions, status, steps }
  }

  const answer = (result: object) => JSON.stringify({ ok: true, result }, null, 2)

  test('is the tab each launch reply says it created, in every shape orca answers', () => {
    const shapes = [
      { outcome: { kind: 'terminal', handle: CHILD } },
      { launch: { outcome: { handle: CHILD } } },
      { terminal: { processId: 1, handle: CHILD, surface: 'visible' } },
      { worktree: {}, startupTerminal: { spawned: true, handle: CHILD, surface: 'background' } },
      { split: { handle: CHILD, tabId: 't' } },
      { agentTerminalHandle: CHILD }
    ]
    for (const result of shapes) {
      expect(launchedTabs(`Exit code 1\n${answer(result)}\n${JSON.stringify({ ok: true, result })}`, new Set([SELF]))).toEqual([CHILD])
    }
  })

  test('is not taken from a list, a send or bare text, even for a tab opened meanwhile', () => {
    const output = [answer({ outcome: { handle: CHILD } }), answer({ terminals: [{ handle: OTHER }] }), answer({ send: { handle: OTHER } }), `${OTHER}  shell  connected`].join('\n')
    expect(launchedTabs(output, new Set())).toEqual([CHILD])
  })

  test('is not a tab that show or read describes, only one a create made', () => {
    const shown = answer({ terminal: { handle: OTHER, connected: true, preview: '' } })
    const read = answer({ terminal: { handle: OTHER, tail: [] } })
    expect(launchedTabs(`${shown}\n${read}`, new Set())).toEqual([])
  })

  test('is found after a line that only starts with a brace, and every one a reply names', () => {
    const both = answer({ startupTerminal: { handle: CHILD }, agentTerminalHandle: OTHER })
    expect(launchedTabs(`{info} starting\n${both}`, new Set())).toEqual([CHILD, OTHER])
    expect(launchedTabs(`{\n${both}`, new Set())).toEqual([CHILD, OTHER])
    expect(launchedTabs(`${both}\n}`, new Set())).toEqual([CHILD, OTHER])
    expect(launchedTabs(both.replaceAll('\n', '\r\n'), new Set())).toEqual([CHILD, OTHER])
  })

  test('is never an open tab, a path or a reply that does not parse', () => {
    expect(launchedTabs(answer({ terminal: { handle: OTHER, surface: 'visible' } }), new Set([OTHER]))).toEqual([])
    expect(launchedTabs(answer({ terminal: { handle: 'term_/../../x', surface: 'visible' } }), new Set())).toEqual([])
    expect(launchedTabs(answer({ terminal: { handle: 'x/term_1', surface: 'visible' } }), new Set())).toEqual([])
    expect(launchedTabs('{\n  nope\n}\nnull', new Set())).toEqual([])
    expect(launchedTabs(`log: ${JSON.stringify({ result: { split: { handle: CHILD } } })}`, new Set())).toEqual([])
    expect(launchedTabs('', new Set())).toEqual([])
  })

  for (const command of [
    'orca agent launch --agent claude',
    'orca terminal create --json',
    'orca terminal split --json',
    'orca worktree create --name x --agent claude',
    'orca terminal \\\n  create --json',
    'h="$(orca terminal create --json)"; echo "$h"'
  ]) {
    test(`is this tab after: ${command}`, async ($, on) => {
      const { written } = await runBash($, on, { command })
      expect(written).toEqual([[`/c/tabs/${CHILD}`, SELF]])
    })
  }

  test('waits for the list of open tabs before the command runs', async ($, on) => {
    const { steps } = await runBash($, on, {})
    expect(steps.filter(step => step !== 'env')).toEqual(['orca terminal list --limit 10000 --json', 'listed', 'bash'])
  })

  test('is never a tab that was already open, whatever its handle looks like', async ($, on) => {
    const stdout = JSON.stringify({ ok: true, result: { terminals: [{ handle: 'term_short' }] } })
    const ran = { result: { stdout: JSON.stringify({ result: { split: { handle: 'term_short' } } }) } }
    const { written } = await runBash($, on, { ran, listing: { stdout } })
    expect(written).toEqual([])
  })

  test('is never a tab that was already open, whatever prints it', async ($, on) => {
    const output = `${reply}\n${JSON.stringify({ result: { split: { handle: OTHER } } })}`
    const { written } = await runBash($, on, { command: 'orca terminal create --json; cat old.log', ran: { result: { stdout: output } } })
    expect(written).toEqual([[`/c/tabs/${CHILD}`, SELF]])
  })

  test('never replaces a parent already recorded', async ($, on) => {
    const { conditions } = await runBash($, on, {})
    expect(conditions).toEqual([0])
  })

  test('is not looked for before the call is allowed', async ($, on) => {
    on('tool.check', () => ({ decision: 'deny', reason: 'no' }))
    const { steps, written } = await runBash($, on, {})
    expect(steps).toEqual([])
    expect(written).toEqual([])
  })

  test('goes under the home when no config folder is set', async ($, on) => {
    const { written } = await runBash($, on, { env: { HOME: '/h', ORCA_TERMINAL_HANDLE: SELF } })
    expect(written).toEqual([[`/h/.claude/tabs/${CHILD}`, SELF]])
  })

  test('is kept when a later step of the command fails', async ($, on) => {
    const ran = { isError: true as const, result: `Exit code 1\n${reply}`, text: `Exit code 1\n${reply}` }
    const { written, status } = await runBash($, on, { ran })
    expect(written).toEqual([[`/c/tabs/${CHILD}`, SELF]])
    expect(status).toEqual([])
  })

  const unknown: [string, Listing][] = [
    ['orca cannot be run', { deny: 'no orca' }],
    ['orca fails', { exitCode: 1 }],
    ['orca answers an error', { stdout: '{"ok":false}' }],
    ['orca answers no JSON', { stdout: 'nope' }]
  ]
  for (const [name, listing] of unknown) {
    test(`is not guessed when ${name}, and the command still runs`, async ($, on) => {
      const { written, status, steps } = await runBash($, on, { listing })
      expect(written).toEqual([])
      expect(status).toHaveLength(1)
      expect(steps).toContain('bash')
    })
  }

  for (const [name, env] of [
    ['outside Orca', { CLAUDE_CONFIG_DIR: '/c' }],
    ['without a home', { ORCA_TERMINAL_HANDLE: SELF }]
  ] as [string, Record<string, string>][]) {
    test(`is not looked for ${name}`, async ($, on) => {
      const { written, status, steps } = await runBash($, on, { env })
      expect(written).toEqual([])
      expect(status).toEqual([])
      expect(steps.filter(step => step !== 'env')).toEqual(['bash'])
    })
  }

  test('costs a command that opens no tab nothing', async ($, on) => {
    const { steps } = await runBash($, on, { command: 'git log && orca terminal list' })
    expect(steps).toEqual(['bash'])
  })
})
