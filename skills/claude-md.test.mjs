import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { dropSection, inlineRules, LINKS, renderBase, RULES, SOURCE_BASE, splitForGemini, staleRules } from './claude-md.mjs'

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

test('agy links both global rule files under ~/.gemini', () => {
  const geminiLinks = LINKS.filter(([target]) => target.startsWith('.gemini/'))
  assert.deepEqual(geminiLinks, [
    ['.gemini/GEMINI.md', join(homedir(), '.config', 'claude-md', 'gemini', 'GEMINI.md')],
    ['.gemini/AGENTS.md', join(homedir(), '.config', 'claude-md', 'gemini', 'AGENTS.md')]
  ])
})

test('rules for agy are split in two files at headings, each under its byte cap, losing nothing', () => {
  const markdown = [section('A', 15_000), section('B', 8_000), section('C', 15_000)].join('\n')
  const parts = splitForGemini(markdown)
  assert.deepEqual(parts.map(part => part.split('\n')[0]), ['## A', '## C'])
  assert.equal(parts.join('\n'), markdown)
  for (const part of parts) assert.ok(Buffer.byteLength(part) <= 24_000)
})

test('rules for agy split at level-1 headings and preserve text before the first heading', () => {
  const preamble = `intro\n${'x'.repeat(15_000)}`
  const rule = `# Autonomy\n${'x'.repeat(15_000)}`
  assert.deepEqual(splitForGemini(`${preamble}\n${rule}`), [preamble, rule])
})

test('rules that fit one file leave the second one empty, up to the exact byte cap', () => {
  assert.deepEqual(splitForGemini('# A\nx'), ['# A\nx', ''])
  const atCap = `# A\n${'x'.repeat(24_000 - 4)}`
  assert.equal(Buffer.byteLength(atCap), 24_000)
  assert.deepEqual(splitForGemini(atCap), [atCap, ''])
  const first = section('A', 12_000)
  const secondFits = `## B\n${'x'.repeat(24_000 - Buffer.byteLength(first) - 1 - 5)}`
  assert.deepEqual(splitForGemini(`${first}\n${secondFits}`), [`${first}\n${secondFits}`, ''])
  const secondOver = `${secondFits}x`
  assert.deepEqual(splitForGemini(`${first}\n${secondOver}`), [first, secondOver])
})

test('the cap counts bytes, not characters', () => {
  const markdown = [`## A\n${'é'.repeat(7_000)}`, `## B\n${'é'.repeat(7_000)}`].join('\n')
  assert.equal(splitForGemini(markdown)[1].split('\n')[0], '## B')
})

test('headings inside fenced blocks, level-3 headings, and mid-line hashes are not places to split', () => {
  const intro = section('Intro', 10_000)
  const fenced = ['## A', '```', 'x'.repeat(10_000), '## not a heading', 'x'.repeat(10_000), '```'].join('\n')
  assert.deepEqual(splitForGemini([intro, fenced].join('\n')), [intro, fenced])
  const withSubheading = ['## A', 'x'.repeat(10_000), '### Sub', 'x'.repeat(10_000)].join('\n')
  assert.deepEqual(splitForGemini([intro, withSubheading].join('\n')), [intro, withSubheading])
  const withInlineHash = ['## A', 'x'.repeat(10_000), 'see ## not a heading', 'x'.repeat(10_000)].join('\n')
  assert.deepEqual(splitForGemini([intro, withInlineHash].join('\n')), [intro, withInlineHash])
})

test('rules that no longer fit fail the install instead of being cut off', () => {
  assert.throws(() => splitForGemini([section('A', 20_000), section('B', 20_000), section('C', 20_000)].join('\n')), /do not fit/)
  assert.throws(() => splitForGemini(section('Huge', 30_000)), /do not fit/)
  assert.throws(() => splitForGemini([section('A', 10_000), section('Huge', 25_000)].join('\n')), /do not fit/)
  assert.throws(() => splitForGemini([section('Huge', 25_000), section('B', 10_000)].join('\n')), /do not fit/)
})

const autonomyRule = readFileSync(join(import.meta.dirname, 'rules', 'autonomy.md'), 'utf8')

test('autonomy.md starts Claude as the reviewer unless the prompt asks for another', () => {
  assert.match(autonomyRule, /scripts\/review\/claude\/start\.mjs --target=<pr url>/)
  assert.doesNotMatch(autonomyRule, /scripts\/review\/(grok|gemini)\/start\.mjs --target/)
  assert.match(autonomyRule, /only when Kiko's prompt\s+asks for that one/)
})

test('autonomy.md closes the review tabs the watcher leaves open', () => {
  assert.match(autonomyRule, /a tab whose checkout changed branch stays: before you report,\s+`orca terminal close --terminal <handle>` your merged or closed PRs' idle,\s+finished `rev:` tabs/)
})

test('autonomy.md watches a restarted review', () => {
  assert.match(autonomyRule, /If\s+it\s+ended,\s+fix\s+what\s+stopped\s+it,\s+restart\s+the\s+review\s+and\s+watch\s+again/)
})

test('autonomy.md saves memory notes only once nothing is left to merge, push or start', () => {
  assert.match(autonomyRule, /MUST: Save memory notes last, once nothing you own is left to merge, push or\s+start: a save can stop on a permission prompt/)
})

const pendingRule = readFileSync(join(import.meta.dirname, 'rules', 'pending.md'), 'utf8')

const PENDING_REQUIRES = [
  ['dates the title', /^# `<22nd HH:MM zone>` <what this chat is about>$/m],
  ['says what the title time is', /title's time is when you last rewrote the file, from `date`, and\s+names the zone of every time in it\. When the zone changes, convert every time\s+already in the file to the new one/],
  ['opens with a goal and its verdict', /^# .*\n\n## Goal\n- `<22nd HH:MM>` \*\*Not reached\.\*\* /m],
  ['puts the one next step right after the goal', /## Goal\n.*\n\n## Next\n- `<22nd HH:MM>` \*\*<the one next step>\*\*/],
  ['asks for a goal only while one stands', /Write `Next` in every file, and `Goal` while one stands/],
  ['hands Kiko the next step when only his work is left', /else your own next step, else what else\s+Kiko\s+owes\. A step of Kiko's starts `\*\*You: `/],
  ['lists a moved item once', /Outside `Goal` and `Next`, an item is in one section only: moving it takes it\s+out of the old one/],
  ['times an item that needs Kiko', /## Needs you\n- `<22nd HH:MM>` /],
  ['times and links an item in progress', /## In progress\n- `<22nd HH:MM>` \*\*\[<repo#number>\]\(<url>\)\*\*/],
  ['times an item not started', /## Not started\n- `<22nd HH:MM>` /],
  ['times, links and measures a done item', /## Done\n- `<22nd HH:MM>` \*\*\[<repo#number>\]\(<url>\)\*\* What changed\. · _<1h 05m>_/],
  ['starts each item with its day and time', /MUST: Start each item with the day of the month and local time it last changed\s+state[^.]*from `date` or from the event itself for a merge/],
  ['keeps the day on today too', /Always include the day, today too/],
  ['keeps the time of an unchanged item', /Keep an item's time when you rewrite the file and its state did not change/],
  ['records the start of an item that leaves In progress', /leaves `In progress` for any section but `Done`, end it\s+with `· started <22nd HH:MM>`, the time it first went into `In progress`\. Keep\s+that same time through later moves, back into `In progress` too, until `Done`/],
  ['measures a done item from its start with date', /add how long it took, written as `1h 05m`:\s+from its `started` time, or without one the time it had in `In progress`, to\s+now or to its merge, computed with `date`, waiting included\. Drop `started`/],
  ['never guesses a duration', /Leave the duration out when the start was not recorded\s+or its month is not certain; never guess/],
  ['forbids tables', /Never use a table/],
  ['makes the PR name the link', /make that name the link, each time, in\s+`Goal` and `Next` too\. Add no second `PR ↗` link/],
  ['forbids bare URLs', /NEVER: Show a bare URL\. Write a short link named for where it goes/],
  ['keeps any other link on its item line', /Put any other link at the end of the item's text, before any `started`\s+time or duration, on the same line, never on a line of its own/]
]

const PENDING_FORBIDS = [
  ['line holding only a URL', /^\s*(<full url>|https?:\/\/\S+|\[[^\]]*\]\([^)]*\)[.,;:!?]*)(\s*·.*)?\s*$/m],
  ['table', /^\s*(\||:?-+:?\s*\|)/m],
  ['separate Updated line', /^Updated /m]
]

for (const [what, pattern] of PENDING_REQUIRES) {
  test(`pending.md ${what}`, () => assert.match(pendingRule, pattern))
}

for (const [what, pattern] of PENDING_FORBIDS) {
  test(`pending.md shows no ${what}`, () => assert.doesNotMatch(pendingRule, pattern))
}

test('the inlined rules are the base followed by every rule, one per line break', () => {
  assert.equal(inlineRules('base', ['one', 'two']), 'base\none\ntwo')
})

test('a rule that opens with Claude Code only is not inlined for other agents', () => {
  const mention = '# Two\n\nWorks in\nClaude Code only when asked.'
  const section = '# Three\n\nText.\n\n## Later\n\nClaude Code only here.'
  assert.equal(inlineRules('base', ['# One\n\nClaude Code only. Do it.', mention, section]), `base\n${mention}\n${section}`)
})

test('a Claude Code only rule checked out with CRLF line endings is left out too', () => {
  assert.equal(inlineRules('base', ['# One\r\n\r\nClaude Code only. Do it.']), 'base')
})

test('only the pending list and the model routing stay out of the other agents files', () => {
  const left = RULES.filter(name => inlineRules('', [readFileSync(join(import.meta.dirname, 'rules', name), 'utf8')]) === '')
  assert.deepEqual(left, ['models.md', 'pending.md'])
})

test('the rules still fit the two agy files beside the installed base', { skip: !existsSync(SOURCE_BASE) }, () => {
  const rules = RULES.map(name => readFileSync(join(import.meta.dirname, 'rules', name), 'utf8'))
  assert.doesNotThrow(() => splitForGemini(inlineRules(readFileSync(SOURCE_BASE, 'utf8'), rules)))
})
