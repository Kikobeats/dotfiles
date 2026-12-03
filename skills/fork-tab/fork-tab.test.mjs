import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { createArgs, forkCommand, isSessionId, projectDir, promptOf, quoteFor, resolveSession } from './lib.mjs'
import { SKILLS } from '../linked-skills.mjs'

const SESSION = '11111111-2222-4333-8444-555555555555'
const OLDER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

const echoThrough = (shell, quoted) =>
  execFileSync(shell, ['-c', `printf %s ${quoted}`], { encoding: 'utf8' })

test('/fork-tab is linked from this repo and hands the session id and arguments to its script', () => {
  const skill = SKILLS.find(({ name }) => name === 'fork-tab')
  assert.equal(skill.source, join(import.meta.dirname))
  const body = readFileSync(join(skill.source, 'SKILL.md'), 'utf8')
  assert.match(body, /^name: fork-tab$/m)
  assert.match(body, /^disable-model-invocation: true$/m)
  assert.match(body, /start\.mjs" "\$\{CLAUDE_SESSION_ID\}" "\$ARGUMENTS"/)
  assert.match(body, /\|\| true/)
})

test('only a uuid counts as a session id', () => {
  assert.equal(isSessionId(SESSION), true)
  assert.equal(isSessionId(''), false)
  assert.equal(isSessionId('${CLAUDE_SESSION_ID}'), false)
  assert.equal(isSessionId(undefined), false)
})

test('the project folder follows how Claude Code names it', () => {
  assert.equal(
    projectDir('/Users/me/code/my-app', '/Users/me'),
    '/Users/me/.claude/projects/-Users-me-code-my-app'
  )
  assert.equal(projectDir('/a/b.c_d', '/h'), '/h/.claude/projects/-a-b-c-d')
})

test('the given session id wins, without reading transcripts', () => {
  const transcripts = () => assert.fail('should not list transcripts')
  assert.equal(resolveSession({ given: SESSION, transcripts }), SESSION)
})

test('without an id, the most recently written transcript is the live session', () => {
  const transcripts = () => [
    { name: `${OLDER}.jsonl`, modifiedMs: 1 },
    { name: `${SESSION}.jsonl`, modifiedMs: 5 },
    { name: 'notes.jsonl', modifiedMs: 9 },
    { name: `${OLDER}.json`, modifiedMs: 10 }
  ]
  assert.equal(resolveSession({ given: '', transcripts }), SESSION)
  assert.equal(resolveSession({ given: '', transcripts: () => [] }), null)
})

test('the tab resumes a fork of the session, with no prompt when none is given', () => {
  assert.equal(
    forkCommand({ sessionId: SESSION, prompt: '', shell: '/bin/zsh' }),
    `claude --resume ${SESSION} --fork-session`
  )
})

for (const shell of ['/bin/zsh', '/bin/bash', '/opt/homebrew/bin/fish']) {
  test(`a prompt with quotes and backslashes survives ${shell}`, { skip: !safeExists(shell) }, () => {
    const prompt = `don't touch "src", path C:\\tmp and \\\\server; echo $HOME \`id\``
    assert.equal(echoThrough(shell, quoteFor(shell)(prompt)), prompt)
  })
}

test('the terminal opens focused in the same workspace, titled fork', () => {
  assert.deepEqual(createArgs({ command: 'claude', cwd: '/repo' }), [
    'terminal', 'create',
    '--worktree', 'path:/repo',
    '--title', 'fork',
    '--command', 'claude',
    '--focus',
    '--json'
  ])
})

test('the prompt is everything after the session id', () => {
  assert.equal(promptOf(['node', 'start.mjs', SESSION, 'talk about', 'html']), 'talk about html')
  assert.equal(promptOf(['node', 'start.mjs', SESSION, '']), '')
  assert.equal(promptOf(['node', 'start.mjs', SESSION]), '')
})

function safeExists (shell) {
  try {
    execFileSync(shell, ['-c', 'true'])
    return true
  } catch {
    return false
  }
}
