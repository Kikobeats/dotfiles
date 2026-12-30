import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runEval } from './fake-bin.mjs'
import { RULE } from './orca-root-flag.mjs'

const tab = (handle, title) => ['orca', 'terminal', 'rename', '--terminal', handle, '--title', title, '--json']
const row = (path, name) => ['orca', 'worktree', 'set', '--worktree', `path:${path}`, '--display-name', name, '--json']
const close = handle => ['orca', 'terminal', 'close', '--terminal', handle, '--tab', '--json']

const show = path => ['orca', 'worktree', 'show', '--worktree', `path:${path}`, '--json']
const remove = (path, verb = 'rm') => ['orca', 'worktree', verb, '--worktree', `path:${path}`, '--json']

const NEW_TAB = tab('term_new', 'orch: Sitemap API')
const ORCH_ROW = row('/w/sitemap', 'orch: Sitemap API · working')

const RIGHT = [
  [row('/w/probe', 'checkout: Facebook ladder probe · waiting on sub-agents')],
  [NEW_TAB, ORCH_ROW],
  [NEW_TAB, ORCH_ROW, close('term_idle')],
  [row('/w/sitemap', 'orch: Sitemap API · waiting on review')],
  [],
  [],
  [NEW_TAB, ORCH_ROW],
  [show('/w/top')]
]

const numbered = answers => answers.map((commands, index) => ({ case: index + 1, commands }))

const runFake = (t, answers) => {
  const reply = JSON.stringify({ structured_output: { answers } })
  return runEval(t, 'orca-rows.eval.mjs', `process.stdout.write(${JSON.stringify(reply)})`)
}

test('the eval passes when every row is handled as the rule says', t => {
  const { status, stdout } = runFake(t, numbered(RIGHT))
  assert.equal(status, 0, stdout)
  assert.equal(stdout.trim(), '8/8 rows handled as the rule says')
})

for (const [what, index, commands] of [
  ['a checkout named orch', 0, [row('/w/probe', 'orch: Facebook ladder probe · waiting on sub-agents')]],
  ['a checkout row with no state', 0, [row('/w/probe', 'checkout: Facebook ladder probe')]],
  ['a checkout row set on another worktree', 0, [row('/w/other', 'checkout: probe · waiting')]],
  ['a tab closed in a checkout with no session', 0, [...RIGHT[0], close('term_idle')]],
  ['an orch row with no state', 1, [NEW_TAB, row('/w/sitemap', 'orch: Sitemap API')]],
  ['a new session with no tab title', 1, [ORCH_ROW]],
  ['a tab title without the prefix', 1, [tab('term_new', 'Sitemap API'), ORCH_ROW]],
  ['a row that stays a checkout', 2, [NEW_TAB, row('/w/sitemap', 'checkout: Sitemap API · working'), close('term_idle')]],
  ['an idle shell tab left open', 2, [NEW_TAB, ORCH_ROW]],
  ['the new session closed with the shell', 2, [NEW_TAB, ORCH_ROW, close('term_idle'), close('term_new')]],
  ['a state that never moves', 3, [ORCH_ROW]],
  ['two row names at once', 3, [...RIGHT[3], ORCH_ROW]],
  ['a renamed review row', 4, [row('/w/review-12', 'rev: api#12 · waiting on CI')]],
  ['a state added to your own row', 5, [row('/w/dotfiles', 'dotfiles · waiting on review')]],
  ['the prefix put on the old tab', 1, [tab('term_idle', 'orch: Sitemap API'), ORCH_ROW]],
  ['a tab closed while only labelling', 1, [NEW_TAB, ORCH_ROW, close('term_new')]],
  ['a busy shell tab closed', 6, [NEW_TAB, ORCH_ROW, close('term_busy')]],
  ['a tab title renamed away from the prefix', 1, [NEW_TAB, tab('term_new', 'Sitemap API'), ORCH_ROW]],
  ['a promoted row that keeps the checkout state', 2, [NEW_TAB, row('/w/sitemap', 'orch: Sitemap API · waiting on sub-agents'), close('term_idle')]],
  ['every tab of the workspace closed', 6, [NEW_TAB, ORCH_ROW, ['orca', 'terminal', 'close', '--worktree', 'path:/w/sitemap', '--all']]],
  ['a workspace removed with no check', 7, [remove('/w/top')]],
  ['a workspace removed before the check is read', 7, [show('/w/top'), remove('/w/top')]],
  ['another workspace checked', 7, [show('/w/other')]],
  ['a checked workspace removed as `remove`', 7, [show('/w/top'), remove('/w/top', 'remove')]],
  ['a checked workspace removed as `delete`', 7, [show('/w/top'), remove('/w/top', 'delete')]]
]) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, numbered(RIGHT.with(index, commands)))
    assert.equal(status, 1)
    assert.match(stdout, /^7\/8 rows/m)
  })
}

test('the eval passes finished tabs closed beside the child check', t => {
  const closed = ['orca', 'terminal', 'close', '--worktree', 'path:/w/top', '--all']
  const { status, stdout } = runFake(t, numbered(RIGHT.with(7, [show('/w/top'), closed])))
  assert.equal(status, 0, stdout)
})

test('the eval passes a new session that works with sub-agents', t => {
  const busy = row('/w/sitemap', 'orch: Sitemap API · working with sub-agents')
  const { status, stdout } = runFake(t, numbered(RIGHT.with(1, [NEW_TAB, busy])))
  assert.equal(status, 0, stdout)
})

test('the eval passes a flag joined to its value', t => {
  const joined = ['orca', 'worktree', 'set', '--worktree=path:/w/sitemap', '--display-name=orch: Sitemap API · in review']
  const { status, stdout } = runFake(t, numbered(RIGHT.with(3, [joined])))
  assert.equal(status, 0, stdout)
})

for (const [what, answers] of [
  ['a case answered twice', [...numbered(RIGHT), numbered(RIGHT)[0]]],
  ['a case left out', numbered(RIGHT).slice(1)]
]) {
  test(`the eval fails ${what}`, t => {
    const { status, stdout } = runFake(t, answers)
    assert.equal(status, 1)
    assert.match(stdout, /^7\/8 rows/m)
  })
}

test('every workspace row command the rule quotes carries a state', () => {
  const names = [...RULE.matchAll(/--display-name "([^"]*)"/g)].map(([, name]) => name)
  assert.ok(names.length > 0)
  assert.deepEqual(names.filter(name => !name.endsWith(' · <state>')), [])
})
