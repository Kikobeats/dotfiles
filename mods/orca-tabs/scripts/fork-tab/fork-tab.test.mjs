import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'

import { createArgs, forkCommand, isSessionId, optionsOf, quoteFor } from './lib.mjs'
import { tempDir } from '../../../../skills/temp-dir.mjs'

const SESSION = '11111111-2222-4333-8444-555555555555'
const HOSTILE_PROMPT = `don't touch "src", C:\\tmp \\\\server; $(printf PROBE) \`id\` $HOME`
const START = join(import.meta.dirname, 'start.mjs')

const shellExists = shell => {
  try {
    execFileSync(shell, ['-c', 'true'])
    return true
  } catch {
    return false
  }
}

const echoThrough = (shell, quoted) =>
  execFileSync(shell, ['-c', `printf %s ${quoted}`], { encoding: 'utf8' })

const withStubOrca = (reply, run) => {
  const dir = tempDir('fork-tab-')
  const argsFile = join(dir, 'args.json')
  const orca = join(dir, 'orca')
  writeFileSync(orca, `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)))\nconsole.log(${JSON.stringify(JSON.stringify(reply))})\n`)
  chmodSync(orca, 0o755)
  const start = args => {
    try {
      return execFileSync(process.execPath, [START, ...args], {
        encoding: 'utf8',
        cwd: dir,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ORCA_TERMINAL_HANDLE: 'term_caller', CLAUDE_CONFIG_DIR: join(dir, 'claude') }
      })
    } catch (error) {
      return error.stdout
    }
  }
  const sentCommand = () => {
    if (!existsSync(argsFile)) return null
    const args = JSON.parse(readFileSync(argsFile, 'utf8'))
    return args[args.indexOf('--command') + 1]
  }
  try {
    const parentOf = child => readFileSync(join(dir, 'claude', 'tabs', child), 'utf8')
    run({ dir, start, sentCommand, parentOf })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('only a uuid counts as a session id, so an unfilled placeholder is refused', () => {
  assert.equal(isSessionId(SESSION), true)
  assert.equal(isSessionId(''), false)
  assert.equal(isSessionId('${CLAUDE_SESSION_ID}'), false)
  assert.equal(isSessionId(undefined), false)
})

test('options are read by name and unknown ones are refused', () => {
  assert.deepEqual(optionsOf(['--session', SESSION, '--prompt=  hi there\n']), { session: SESSION, prompt: 'hi there' })
  assert.deepEqual(optionsOf(['--prompt=--not-an-option']), { session: '', prompt: '--not-an-option' })
  assert.deepEqual(optionsOf([]), { session: '', prompt: '' })
  assert.throws(() => optionsOf(['--prompt-file', '/tmp/p.txt']))
})

test('the tab resumes a fork of the session, with no prompt when none is given', () => {
  assert.equal(forkCommand({ sessionId: SESSION, prompt: '', shell: '/bin/zsh' }), `claude --resume ${SESSION} --fork-session`)
})

for (const shell of ['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/fish']) {
  test(`a hostile prompt comes back byte for byte through ${shell}`, { skip: !shellExists(shell) }, () => {
    assert.equal(echoThrough(shell, quoteFor(shell)(HOSTILE_PROMPT)), HOSTILE_PROMPT)
  })
}

test('the terminal opens focused in the same workspace, titled fork', () => {
  assert.deepEqual(createArgs({ command: 'claude', cwd: '/repo' }), [
    'terminal', 'create', '--worktree', 'path:/repo', '--title', 'fork', '--command', 'claude', '--focus', '--json'
  ])
})

test('start.mjs hands the prompt to orca unexpanded', () => {
  withStubOrca({ ok: true }, ({ start, sentCommand }) => {
    assert.match(start(['--session', SESSION, `--prompt=${HOSTILE_PROMPT}\n`]), new RegExp(`^Forked session ${SESSION} into a new Orca tab`))
    assert.equal(sentCommand(), forkCommand({ sessionId: SESSION, prompt: HOSTILE_PROMPT, shell: userInfo().shell }))
  })
})

test('start.mjs records this tab as the parent of the fork', () => {
  withStubOrca({ ok: true, result: { terminal: { handle: 'term_fork' } } }, ({ start, parentOf }) => {
    start(['--session', SESSION])
    assert.equal(parentOf('term_fork'), 'term_caller')
  })
})

test('start.mjs without a prompt forks with no prompt', () => {
  withStubOrca({ ok: true }, ({ start, sentCommand }) => {
    start(['--session', SESSION])
    assert.equal(sentCommand(), `claude --resume ${SESSION} --fork-session`)
  })
})

test('start.mjs refuses to guess when the session id is missing', () => {
  withStubOrca({ ok: true }, ({ start, sentCommand }) => {
    assert.match(start(['--session', 'not-a-session', '--prompt=hi']), /^fork-tab: this session has no id to fork/)
    assert.equal(sentCommand(), null)
  })
})

test('start.mjs reports an orca failure on one line', () => {
  withStubOrca({ ok: false, error: { message: 'workspace not found' } }, ({ start }) => {
    assert.equal(start(['--session', SESSION]).trim(), 'fork-tab: orca terminal create failed: workspace not found')
  })
})
