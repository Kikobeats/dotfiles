import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { dropSection, renderBase, splitForGemini, staleRules } from './claude-md.mjs'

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

const section = (title, bytes) => `## ${title}\n${'x'.repeat(bytes)}`

test('rules for agy are split in two files at headings, each under its byte cap, losing nothing', () => {
  const markdown = [section('A', 15_000), section('B', 8_000), section('C', 15_000)].join('\n')
  const parts = splitForGemini(markdown)
  assert.deepEqual(parts.map(part => part.split('\n')[0]), ['## A', '## C'])
  assert.equal(parts.join('\n'), markdown)
  for (const part of parts) assert.ok(Buffer.byteLength(part) <= 24_000)
})

test('rules that fit one file leave the second one empty', () => {
  assert.deepEqual(splitForGemini('# A\nx'), ['# A\nx', ''])
})

test('the cap counts bytes, not characters', () => {
  const markdown = [`## A\n${'é'.repeat(7_000)}`, `## B\n${'é'.repeat(7_000)}`].join('\n')
  assert.equal(splitForGemini(markdown)[1].split('\n')[0], '## B')
})

test('a heading inside a fenced example is not a place to split', () => {
  const fenced = ['## A', '```', '## not a heading', 'x'.repeat(20_000), '```'].join('\n')
  assert.deepEqual(splitForGemini([fenced, section('B', 10_000)].join('\n')), [fenced, section('B', 10_000)])
})

test('rules that no longer fit fail the install instead of being cut off', () => {
  assert.throws(() => splitForGemini([section('A', 20_000), section('B', 20_000), section('C', 20_000)].join('\n')), /do not fit/)
  assert.throws(() => splitForGemini(section('Huge', 30_000)), /do not fit/)
})
