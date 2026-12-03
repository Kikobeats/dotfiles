import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dropSection, renderBase } from './claude-md.mjs'

const upstream = [
  '# CLAUDE.md',
  '## Task sizing',
  'see "Branching", Julien',
  '## Branching — one session, one worktree, one branch',
  'worktree setup',
  '### Setup',
  '```bash',
  'git worktree add',
  '```',
  '## Safety',
  'carve-out'
].join('\n')

test('the Branching section is dropped with its subsections, the rest is kept', () => {
  assert.equal(
    renderBase(upstream),
    ['# CLAUDE.md', '## Task sizing', 'see "Branching", Kiko', '## Safety', 'carve-out'].join('\n')
  )
})

test('a section at the end of the file is dropped to the end', () => {
  assert.equal(dropSection('# A\n## Keep\nx\n## Branching\ny', '## Branching'), '# A\n## Keep\nx')
})

test('a heading that only starts with the same word is not dropped', () => {
  assert.throws(() => dropSection('## Branchings\nx', '## Branching'), /no "## Branching" section/)
})

test('an upstream rename fails the install instead of loading the section twice', () => {
  assert.throws(() => renderBase('# CLAUDE.md\n## Git\nx'), /no "## Branching" section/)
})
