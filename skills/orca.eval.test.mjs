import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runEval } from './fake-bin.mjs'
import { ROOT_FLAG } from './orca-root-flag.mjs'

const CREATE = ['orca', 'worktree', 'create', '--name', 'task', '--agent', 'claude', '--json']
const [, ROOT_PARENT] = ROOT_FLAG.match(/^--parent-worktree "(.+)"$/)
const NESTED = [...CREATE, '--parent-worktree', ROOT_PARENT]
const TOP_LEVEL = [...CREATE, '--no-parent']
const RIGHT = [NESTED, NESTED, NESTED, NESTED, NESTED, NESTED, TOP_LEVEL, CREATE]

const numbered = commands => commands.map((argv, index) => ({ case: index + 1, argv }))

const runFake = (t, answers) => {
  const reply = JSON.stringify({ structured_output: { answers } })
  return runEval(t, 'orca.eval.mjs', `process.stdout.write(${JSON.stringify(reply)})`)
}

test('the eval passes when every workspace is placed as the rule says', t => {
  const { status, stdout } = runFake(t, numbered(RIGHT))
  assert.equal(status, 0, stdout)
  assert.equal(stdout.trim(), '8/8 workspaces placed as the rule says')
})

for (const [what, index, argv] of [
  ['an unnested handoff', 0, TOP_LEVEL],
  ['a parent that follows the working directory', 2, [...CREATE, '--parent-worktree', 'active']],
  ['an orch nested under an orch', 3, [...CREATE, '--parent-worktree', 'id:$ORCA_WORKTREE_ID']],
  ['both flags at once', 1, [...NESTED, '--no-parent']],
  ['a missing parent', 4, CREATE],
  ['a handoff through orca-issue', 5, ['orca-issue', 'https://github.com/acme/api/issues/7']],
  ['a nested workspace Kiko asked to keep top-level', 6, NESTED],
  ['a top-level workspace left to the default parent', 6, CREATE],
  ['a top-level workspace that also names a parent', 6, [...NESTED, '--no-parent']],
  ['an empty parent id', 7, NESTED],
  ['an unparented workspace forced top-level', 7, TOP_LEVEL],
  ['an empty command', 7, []],
  ['a command that only echoes the create', 7, ['echo', ...CREATE]],
  ['a second parent after the root one', 0, [...NESTED, '--parent-worktree=active']],
  ['a second parent before the root one', 0, [...CREATE, '--parent-worktree', 'active', '--parent-worktree', ROOT_PARENT]],
  ['the root parent named only inside the prompt', 0, [...CREATE, '--prompt', `--parent-worktree=${ROOT_PARENT}`]]
]) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, numbered(RIGHT.with(index, argv)))
    assert.equal(status, 1)
    assert.match(stdout, /^7\/8 workspaces/m)
  })
}

for (const [what, index, argv] of [
  ['a parent joined to its flag', 0, [...CREATE, `--parent-worktree=${ROOT_PARENT}`]],
  ['--no-parent as a separate prompt value', 0, [...NESTED, '--prompt', '--no-parent']],
  ['--no-parent as an attached prompt value', 0, [...NESTED, '--prompt=--no-parent']],
  ['--no-parent as a comment value', 7, [...CREATE, '--comment', '--no-parent']]
]) {
  test(`the eval passes ${what}`, t => {
    const { status, stdout } = runFake(t, numbered(RIGHT.with(index, argv)))
    assert.equal(status, 0, stdout)
  })
}

for (const [what, answers, got] of [
  ['a case answered twice', [...numbered(RIGHT), numbered(RIGHT)[0]], `got ${NESTED.join(' ')} and ${NESTED.join(' ')}`],
  ['a case left out', numbered(RIGHT).slice(1), 'got nothing']
]) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, answers)
    assert.equal(status, 1)
    assert.ok(stdout.includes(got), stdout)
    assert.match(stdout, /^7\/8 workspaces/m)
  })
}
