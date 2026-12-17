import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { dropSection, renderBase, staleRules } from './claude-md.mjs'

test('every rule file shipped in this package is listed, so install links it instead of pruning it', () => {
  const shipped = readdirSync(join(import.meta.dirname, 'rules')).filter(name => name.endsWith('.md'))
  assert.ok(shipped.includes('orca.md'))
  assert.deepEqual(staleRules(shipped), [])
})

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
  'carve-out',
  'Print the PR URL. A human merges it; you do not, unless Julien says so. Respects Safety.'
].join('\n')

test('the Branching section is dropped with its subsections, the rest is kept', () => {
  assert.equal(
    renderBase(upstream),
    [
      '# CLAUDE.md',
      '## Task sizing',
      'see "Branching", Kiko',
      '## Safety',
      'carve-out',
      'Print the PR URL. Then review, watch and merge it as autonomy.md says. Respects Safety.'
    ].join('\n')
  )
})

test('an upstream rewording of who merges fails the install instead of contradicting autonomy.md', () => {
  assert.throws(() => renderBase('## Branching\nx\n## Safety\nA person merges it.'), /no longer says "A human merges it/)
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

test('a heading inside a fenced example does not end the section', () => {
  const markdown = [
    '## Branching',
    '```bash',
    '## not a heading',
    '```',
    '~~~',
    '## nor this',
    '~~~',
    'still Branching',
    '## Safety',
    'kept'
  ].join('\n')
  assert.equal(dropSection(markdown, '## Branching'), '## Safety\nkept')
})

test('a fenced line that looks like the heading is not the section start', () => {
  const markdown = ['```', '## Branching', '```', '## Branching', 'x', '## Safety'].join('\n')
  assert.equal(dropSection(markdown, '## Branching'), '```\n## Branching\n```\n## Safety')
})

test('a rule file no longer listed is stale, listed rules and other files are not', () => {
  assert.deepEqual(
    staleRules(['branching.md', 'unattended-runs.md', 'pr-review.md', 'notes.txt', '.DS_Store']),
    ['unattended-runs.md']
  )
})
