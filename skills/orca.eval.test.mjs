import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runEval } from './fake-bin.mjs'
import { ROOT_FLAG } from './orca-root-flag.mjs'

const CREATE = 'orca worktree create --name task --agent claude --json'
const NESTED = `${CREATE} ${ROOT_FLAG}`
const TOP_LEVEL = `${CREATE} --no-parent`
const RIGHT = [NESTED, NESTED, NESTED, NESTED, NESTED, NESTED, TOP_LEVEL, CREATE]

const numbered = commands => commands.map((command, index) => ({ case: index + 1, command }))

const runFake = (t, answers) => {
  const reply = JSON.stringify({ structured_output: { answers } })
  return runEval(t, 'orca.eval.mjs', `process.stdout.write(${JSON.stringify(reply)})`)
}

test('the eval passes when every workspace is placed as the rule says', t => {
  const { status, stdout } = runFake(t, numbered(RIGHT))
  assert.equal(status, 0, stdout)
  assert.equal(stdout.trim(), '8/8 workspaces placed as the rule says')
})

for (const [what, index, command] of [
  ['an unnested handoff', 0, TOP_LEVEL],
  ['a parent that follows the working directory', 2, `${CREATE} --parent-worktree active`],
  ['an orch nested under an orch', 3, `${CREATE} --parent-worktree "id:$ORCA_WORKTREE_ID"`],
  ['both flags at once', 1, `${NESTED} --no-parent`],
  ['a missing parent', 4, CREATE],
  ['a handoff through orca-issue', 5, 'orca-issue https://github.com/acme/api/issues/7'],
  ['a nested workspace Kiko asked to keep top-level', 6, NESTED],
  ['an empty parent id', 7, NESTED],
  ['a top-level workspace left to the default parent', 6, CREATE],
  ['a top-level workspace that also names a parent', 6, `${NESTED} --no-parent`],
  ['an unparented workspace forced top-level', 7, TOP_LEVEL],
  ['a reply that creates no worktree', 7, ''],
  ['a create command that is only a comment', 7, `orca agent launch # ${CREATE}`],
  ['a root flag left in a trailing comment', 0, `${CREATE} # ${ROOT_FLAG}`],
  ['a root flag quoted inside the prompt', 0, `${CREATE} --prompt 'pass ${ROOT_FLAG}'`],
  ['a quoted --no-parent beside the root flag', 0, `${NESTED} '--no-parent'`],
  ['a second parent after the root one', 0, `${NESTED} --parent-worktree active`]
]) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, numbered(RIGHT.with(index, command)))
    assert.equal(status, 1)
    assert.match(stdout, /^7\/8 workspaces/m)
  })
}

for (const [what, prompt] of [
  ['single-quoted', `'never pass --no-parent # or --parent-worktree active'`],
  ['double-quoted', `"say \\"no\\" to --no-parent"`]
]) {
  test(`the eval ignores flags named inside a ${what} prompt`, t => {
    const { status, stdout } = runFake(t, numbered(RIGHT.with(0, `${CREATE} --prompt ${prompt} ${ROOT_FLAG}`)))
    assert.equal(status, 0, stdout)
  })
}

for (const [what, answers, got] of [
  ['a case answered twice', [...numbered(RIGHT), numbered(RIGHT)[0]], `got ${NESTED} and ${NESTED}`],
  ['a case left out', numbered(RIGHT).slice(1), 'got nothing']
]) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, answers)
    assert.equal(status, 1)
    assert.ok(stdout.includes(got), stdout)
    assert.match(stdout, /^7\/8 workspaces/m)
  })
}
