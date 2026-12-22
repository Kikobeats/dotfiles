import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, test } from 'claude-code/testing'

import { COMMANDS, launchedTabs } from './hooks/register'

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
    expect(registered.sort()).toEqual(['review-claude', 'review-gemini', 'review-grok'])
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

describe('the parent of a new tab', () => {
  const SELF = 'term_00000000-0000-4000-8000-000000000001'
  const CHILD = 'term_00000000-0000-4000-8000-000000000002'
  const reply = JSON.stringify({ result: { outcome: { handle: CHILD } }, caller: SELF })

  test('is this tab for every way orca opens one', () => {
    for (const command of ['orca agent launch --agent claude', 'orca terminal create --json', 'orca worktree create --name x --agent claude']) {
      expect(launchedTabs(command, reply, SELF)).toEqual([CHILD])
    }
  })

  test('is not guessed from commands that list or read tabs', () => {
    expect(launchedTabs('orca terminal list --json', reply, SELF)).toEqual([])
    expect(launchedTabs('orca terminal create && orca terminal list', reply, SELF)).toEqual([])
    expect(launchedTabs('git log', reply, SELF)).toEqual([])
  })

  test('is never a tab the command names, such as the one a split or a send points at', () => {
    const OTHER = 'term_00000000-0000-4000-8000-000000000003'
    const output = `${reply}\n${JSON.stringify({ result: { send: { handle: OTHER } } })}`
    expect(launchedTabs(`orca terminal create --json && orca terminal send --terminal ${OTHER} --text hi`, output, SELF)).toEqual([CHILD])
  })

  test('is not taken from a launch that is only quoted', () => {
    expect(launchedTabs('grep -rn "orca terminal create" logs', reply, SELF)).toEqual([])
    expect(launchedTabs("rg 'orca agent launch' docs", reply, SELF)).toEqual([])
  })

  test('survives a prompt that names orca terminal list, quoted or in a heredoc', () => {
    expect(launchedTabs('orca agent launch --prompt "do not run orca terminal list"', reply, SELF)).toEqual([CHILD])
    const heredoc = `orca agent launch --prompt "$(cat <<'EOF'\nrun orca terminal show first\nEOF\n)" --json`
    expect(launchedTabs(heredoc, reply, SELF)).toEqual([CHILD])
  })

  test('is found inside a quoted command substitution', () => {
    expect(launchedTabs('a="$(date)"; h="$(orca terminal create --json)"; echo "$h"', reply, SELF)).toEqual([CHILD])
    expect(launchedTabs('a="$(date)"; orca terminal create; echo "x"', reply, SELF)).toEqual([CHILD])
  })

  test('is found past a comment with an apostrophe and across a continued line', () => {
    expect(launchedTabs("# don't wait\norca agent launch --prompt 'go'", reply, SELF)).toEqual([CHILD])
    expect(launchedTabs("echo it\\'s\norca agent launch --prompt 'go'", reply, SELF)).toEqual([CHILD])
    expect(launchedTabs('orca terminal \\\n  create --json', reply, SELF)).toEqual([CHILD])
    expect(launchedTabs('git log # then orca terminal create', reply, SELF)).toEqual([])
    expect(launchedTabs('echo "#1"; orca terminal create', reply, SELF)).toEqual([CHILD])
    expect(launchedTabs('git log # $(orca terminal create)', reply, SELF)).toEqual([])
    expect(launchedTabs('echo a#b; orca terminal create', reply, SELF)).toEqual([CHILD])
    expect(launchedTabs('\\orca terminal create', reply, SELF)).toEqual([CHILD])
  })

  test('reads single quotes, here-strings and quoted heredoc marks as the shell does', () => {
    expect(launchedTabs("echo '$(orca terminal create)'", reply, SELF)).toEqual([])
    expect(launchedTabs('grep x <<<word\norca terminal create\nword', reply, SELF)).toEqual([CHILD])
    expect(launchedTabs('echo "mark <<EOF"\norca terminal create\nEOF', reply, SELF)).toEqual([CHILD])
    expect(launchedTabs('cat <<EOF | wc -l\norca terminal create\nEOF', reply, SELF)).toEqual([])
  })

  test('follows nesting, redirected heredocs and arithmetic', () => {
    const found = [
      'cat <<EOF 2>&1\nnotes\nEOF\norca terminal create',
      "cat <<'EOF' > orca.md\norca terminal list\nEOF\norca terminal create",
      'cat <<A <<B\norca terminal list\nA\norca terminal list\nB\norca terminal create',
      'cat <<-EOF\n\torca terminal list\n\tEOF\norca terminal create',
      'cat <<END-OF\nnotes\nEND-OF\norca terminal create',
      'cat <<\\EOF\norca terminal list\nEOF\norca terminal create',
      'echo $((1<<n))\norca terminal create',
      'echo "$((1<<n))"\norca terminal create\n',
      'echo "id: $(orca terminal create --json)"',
      'echo "$(cd a && (ls)) don\'t"; orca terminal create',
      '(cd a; echo ")"); orca terminal create',
      'h="`orca terminal create`"',
      'echo "$( (ls); orca terminal create )"',
      'cat <<EOF\nnotes\nEOF\necho done\norca terminal create'
    ]
    for (const command of found) expect(launchedTabs(command, reply, SELF)).toEqual([CHILD])
    expect(launchedTabs("echo $'don\\'t'; orca terminal create; echo 'x'", reply, SELF)).toEqual([CHILD])
    expect(launchedTabs("echo $'orca terminal create'", reply, SELF)).toEqual([])
    expect(launchedTabs('h="`echo \'orca terminal create\'`"', reply, SELF)).toEqual([])
    expect(launchedTabs('cat <<EOF\norca terminal create', reply, SELF)).toEqual([])
    expect(launchedTabs('cat <<EOF\nEOFS\norca terminal create\nEOF', reply, SELF)).toEqual([])
    expect(launchedTabs('echo "$(date) then orca terminal create"', reply, SELF)).toEqual([])
    expect(launchedTabs('echo "say \\"orca terminal create\\""', reply, SELF)).toEqual([])
  })

  const runBash = async ($: Engine, on: On, ran: { result: unknown; isError?: true; text?: string }, env: Record<string, string>) => {
    const written: [string, string][] = []
    const status: unknown[] = []
    on('env.get', (_, e) => ({ value: env[e.name] }))
    on('fs.write', (_, e) => {
      written.push([e.path, e.text])
      return { value: undefined }
    })
    on('ui.status', (_, e) => {
      status.push(e)
      return { value: undefined }
    })
    on('tool.call', () => ran)
    await $.tool.call({ tool: 'Bash', command: 'orca agent launch --agent claude --json' })
    return { written, status }
  }

  test('is written after a launch from Bash', async ($, on) => {
    const { written } = await runBash($, on, { result: { stdout: reply, stderr: '' } }, { CLAUDE_CONFIG_DIR: '/c', ORCA_TERMINAL_HANDLE: SELF })
    expect(written).toEqual([[`/c/tabs/${CHILD}`, SELF]])
  })

  test('goes under the home when no config folder is set', async ($, on) => {
    const { written } = await runBash($, on, { result: { stdout: reply, stderr: '' } }, { HOME: '/h', ORCA_TERMINAL_HANDLE: SELF })
    expect(written).toEqual([[`/h/.claude/tabs/${CHILD}`, SELF]])
  })

  test('is kept when a later step of the command fails', async ($, on) => {
    const ran = { isError: true as const, result: `Exit code 1\n${reply}`, text: `Exit code 1\n${reply}` }
    const { written, status } = await runBash($, on, ran, { CLAUDE_CONFIG_DIR: '/c', ORCA_TERMINAL_HANDLE: SELF })
    expect(written).toEqual([[`/c/tabs/${CHILD}`, SELF]])
    expect(status).toEqual([])
  })

  test('is not written outside Orca', async ($, on) => {
    const { written, status } = await runBash($, on, { result: { stdout: reply, stderr: '' } }, { CLAUDE_CONFIG_DIR: '/c' })
    expect(written).toEqual([])
    expect(status).toEqual([])
  })

  test('is not written under a folder named undefined when there is no home', async ($, on) => {
    const { written, status } = await runBash($, on, { result: { stdout: reply, stderr: '' } }, { ORCA_TERMINAL_HANDLE: SELF })
    expect(written).toEqual([])
    expect(status).toEqual([])
  })

  test('costs a command that opens no tab nothing', async ($, on) => {
    const asked: string[] = []
    on('env.get', (_, e) => {
      asked.push(e.name)
      return { value: undefined }
    })
    on('tool.call', () => ({ result: { stdout: reply, stderr: '' } }))
    await $.tool.call({ tool: 'Bash', command: 'git log' })
    expect(asked).toEqual([])
  })
})
