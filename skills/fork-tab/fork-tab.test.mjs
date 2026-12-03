import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'

import { createArgs, forkCommand, isSessionId, optionsOf, quoteFor } from './lib.mjs'
import { SKILLS } from '../linked-skills.mjs'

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
  const dir = mkdtempSync(join(tmpdir(), 'fork-tab-'))
  const argsFile = join(dir, 'args.json')
  const orca = join(dir, 'orca')
  writeFileSync(orca, `#!/usr/bin/env node\nrequire('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)))\nconsole.log(${JSON.stringify(JSON.stringify(reply))})\n`)
  chmodSync(orca, 0o755)
  const start = args => {
    try {
      return execFileSync(process.execPath, [START, ...args], {
        encoding: 'utf8',
        cwd: dir,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }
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
    run({ dir, start, sentCommand })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('/fork-tab is linked from this repo and never puts the arguments in a shell command', () => {
  const skill = SKILLS.find(({ name }) => name === 'fork-tab')
  assert.equal(skill.source, import.meta.dirname)
  const body = readFileSync(join(skill.source, 'SKILL.md'), 'utf8')
  assert.match(body, /^name: fork-tab$/m)
  assert.match(body, /^disable-model-invocation: true$/m)
  assert.doesNotMatch(body, /!`/, 'no preprocessed shell command')
  const commands = [...body.matchAll(/`([^`\n]*)`/g)].map(([, code]) => code)
  assert.ok(commands.some(code => code.startsWith('node ')))
  for (const code of commands) assert.doesNotMatch(code, /\$ARGUMENTS/, code)
  assert.match(body, /<fork-tab-prompt>\n\$ARGUMENTS\n<\/fork-tab-prompt>/)
})

test('only a uuid counts as a session id, so an unfilled placeholder is refused', () => {
  assert.equal(isSessionId(SESSION), true)
  assert.equal(isSessionId(''), false)
  assert.equal(isSessionId('${CLAUDE_SESSION_ID}'), false)
  assert.equal(isSessionId(undefined), false)
})

test('options are read by name and unknown ones are refused', () => {
  assert.deepEqual(optionsOf(['--session', SESSION, '--prompt-file', '/tmp/p.txt']), { session: SESSION, promptFile: '/tmp/p.txt' })
  assert.deepEqual(optionsOf([]), { session: '', promptFile: null })
  assert.throws(() => optionsOf(['--prompt', 'hi']))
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

test('start.mjs reads the prompt from its file, hands it to orca unexpanded, and removes the file', () => {
  withStubOrca({ ok: true }, ({ dir, start, sentCommand }) => {
    const promptFile = join(dir, 'prompt.txt')
    writeFileSync(promptFile, `${HOSTILE_PROMPT}\n`)
    assert.match(start(['--session', SESSION, '--prompt-file', promptFile]), new RegExp(`^Forked session ${SESSION} into a new Orca tab`))
    assert.equal(sentCommand(), forkCommand({ sessionId: SESSION, prompt: HOSTILE_PROMPT, shell: userInfo().shell }))
    assert.equal(existsSync(promptFile), false)
  })
})

test('start.mjs without a prompt file forks with no prompt', () => {
  withStubOrca({ ok: true }, ({ start, sentCommand }) => {
    start(['--session', SESSION])
    assert.equal(sentCommand(), `claude --resume ${SESSION} --fork-session`)
  })
})

test('start.mjs refuses to guess when the session id is missing, and still removes the prompt file', () => {
  withStubOrca({ ok: true }, ({ dir, start, sentCommand }) => {
    const promptFile = join(dir, 'prompt.txt')
    writeFileSync(promptFile, 'hi')
    assert.match(start(['--session', '${CLAUDE_SESSION_ID}', '--prompt-file', promptFile]), /^fork-tab: this session has no id to fork/)
    assert.equal(sentCommand(), null)
    assert.equal(existsSync(promptFile), false)
  })
})

test('start.mjs removes a prompt file it cannot read', () => {
  withStubOrca({ ok: true }, ({ dir, start, sentCommand }) => {
    const promptFile = join(dir, 'prompt.txt')
    writeFileSync(promptFile, 'secret')
    chmodSync(promptFile, 0o000)
    assert.match(start(['--session', SESSION, '--prompt-file', promptFile]), /^fork-tab: cannot read the prompt file/)
    assert.equal(sentCommand(), null)
    assert.equal(existsSync(promptFile), false)
  })
})

test('start.mjs reports an orca failure on one line', () => {
  withStubOrca({ ok: false, error: { message: 'workspace not found' } }, ({ start }) => {
    assert.equal(start(['--session', SESSION]).trim(), 'fork-tab: orca terminal create failed: workspace not found')
  })
})
