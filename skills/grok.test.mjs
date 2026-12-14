import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, lstat, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enableCursorHookEntries, replaceFile } from './grok.mjs'

test('a missing config gains the features table', () => {
  assert.equal(enableCursorHookEntries(''), '[features]\ncursor_hook_entries = true\n')
})

test('other tables stay, and the key is added once', () => {
  const existing = '[models]\nid = "grok"\n'
  const once = enableCursorHookEntries(existing)
  assert.equal(once, '[models]\nid = "grok"\n\n[features]\ncursor_hook_entries = true\n')
  assert.equal(enableCursorHookEntries(once), once)
})

test('a features table keeps its other keys and turns the flag on', () => {
  const existing = '[features]\ndock = false\ncursor_hook_entries = false\n\n[ui]\nscreen_mode = "minimal"\n'
  const once = enableCursorHookEntries(existing)
  assert.equal(
    once,
    '[features]\ndock = false\ncursor_hook_entries = true\n\n[ui]\nscreen_mode = "minimal"\n'
  )
  assert.equal(enableCursorHookEntries(once), once)
})

test('the key joins an existing features table after its last setting', () => {
  const existing = '[features]\ndock = false\n\n[ui]\nscreen_mode = "minimal"\n'
  assert.equal(
    enableCursorHookEntries(existing),
    '[features]\ndock = false\ncursor_hook_entries = true\n\n[ui]\nscreen_mode = "minimal"\n'
  )
})

test('a features header with a trailing comment is the same table', () => {
  const existing = '[features] # flags\ndock = false\n\n[ui] # display\nscreen_mode = "minimal"\n'
  const once = enableCursorHookEntries(existing)
  assert.equal(
    once,
    '[features] # flags\ndock = false\ncursor_hook_entries = true\n\n[ui] # display\nscreen_mode = "minimal"\n'
  )
  assert.equal(enableCursorHookEntries(once), once)
})

test('a quoted or spaced features header is the same table', () => {
  assert.equal(
    enableCursorHookEntries('["features"]\ndock = false\n'),
    '["features"]\ndock = false\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries("[ 'features' ]\ndock = false\n"),
    "[ 'features' ]\ndock = false\ncursor_hook_entries = true\n"
  )
  assert.equal(
    enableCursorHookEntries('[ features ]\ndock = false\n'),
    '[ features ]\ndock = false\ncursor_hook_entries = true\n'
  )
})

test('a dotted features key is updated in place instead of opening the table again', () => {
  const existing = 'features.cursor_hook_entries = false\n\n[models]\nid = "grok"\n'
  const once = enableCursorHookEntries(existing)
  assert.equal(once, 'features.cursor_hook_entries = true\n\n[models]\nid = "grok"\n')
  assert.equal(enableCursorHookEntries(once), once)
})

test('another dotted features key gets the flag beside it', () => {
  const existing = 'features.dock = false\n[models]\nid = "grok"\n'
  const once = enableCursorHookEntries(existing)
  assert.equal(once, 'features.dock = false\nfeatures.cursor_hook_entries = true\n[models]\nid = "grok"\n')
  assert.equal(enableCursorHookEntries(once), once)
})

test('an array table ends the features section', () => {
  const existing = '[features]\ndock = false\n[[models]]\nname = "x"\n'
  assert.equal(
    enableCursorHookEntries(existing),
    '[features]\ndock = false\ncursor_hook_entries = true\n[[models]]\nname = "x"\n'
  )
})

test('spaced and quoted dotted keys are updated in place', () => {
  assert.equal(
    enableCursorHookEntries('features . cursor_hook_entries = false\n'),
    'features.cursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('"features".cursor_hook_entries = false\n'),
    'features.cursor_hook_entries = true\n'
  )
})

test('a one-line inline features table is updated in place', () => {
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = false, dock = false }\n'),
    'features = { cursor_hook_entries = true, dock = false }\n'
  )
  const added = enableCursorHookEntries('features = { dock = false }\n')
  assert.match(added, /cursor_hook_entries = true/)
  assert.doesNotMatch(added, /^\[features\]/m)
})

test('a header inside a multiline string is not edited', () => {
  const existing = 'note = """\n[features]\n"""\n[models]\nid = "grok"\n'
  assert.equal(
    enableCursorHookEntries(existing),
    'note = """\n[features]\n"""\n[models]\nid = "grok"\n\n[features]\ncursor_hook_entries = true\n'
  )
})

test('an array of features tables is refused instead of rewritten', () => {
  assert.throws(() => enableCursorHookEntries('[[features]]\nname = "x"\n'), /array of tables/)
})

test('replaceFile keeps a symlink and the target mode', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grok-config-'))
  try {
    const target = join(dir, 'real.toml')
    const link = join(dir, 'config.toml')
    await writeFile(target, 'old\n', { mode: 0o600 })
    await symlink(target, link)
    await replaceFile(link, 'new\n')
    assert.equal(await readFile(target, 'utf8'), 'new\n')
    assert.equal((await lstat(link)).isSymbolicLink(), true)
    assert.equal((await stat(target)).mode & 0o777, 0o600)
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('a triple quote in a comment does not hide the features table', () => {
  const existing = '# note """\n[features]\ndock = false\n'
  assert.equal(enableCursorHookEntries(existing), '# note """\n[features]\ndock = false\ncursor_hook_entries = true\n')
})

test('a nested array value does not end the features table', () => {
  const existing = '[features]\ndock = false\nitems = [\n[[1, 2]]\n]\n'
  assert.equal(
    enableCursorHookEntries(existing),
    '[features]\ndock = false\nitems = [\n[[1, 2]]\n]\ncursor_hook_entries = true\n'
  )
})

test('an empty inline features table has no trailing comma', () => {
  assert.equal(enableCursorHookEntries('features = {}\n'), 'features = { cursor_hook_entries = true }\n')
  assert.equal(enableCursorHookEntries('features = { }\n'), 'features = { cursor_hook_entries = true }\n')
})

test('a quoted inline key is updated instead of duplicated', () => {
  assert.equal(
    enableCursorHookEntries('features = { "cursor_hook_entries" = false }\n'),
    'features = { cursor_hook_entries = true }\n'
  )
})

test('an apostrophe in a one-line multiline string does not hide the next table', () => {
  const existing = 'note = """it\'s"""\n[features]\ndock = false\n'
  assert.equal(
    enableCursorHookEntries(existing),
    'note = """it\'s"""\n[features]\ndock = false\ncursor_hook_entries = true\n'
  )
})

test('the other triple quote does not close a multiline string', () => {
  const inside = 'note = """hello \'\'\'\n[features]\ndock = false\n"""\n[ui]\n'
  assert.equal(
    enableCursorHookEntries(inside),
    'note = """hello \'\'\'\n[features]\ndock = false\n"""\n[ui]\n\n[features]\ncursor_hook_entries = true\n'
  )
  const sameLine = 'note = """hello \'\'\' world"""\n[features]\ndock = false\n'
  assert.equal(
    enableCursorHookEntries(sameLine),
    'note = """hello \'\'\' world"""\n[features]\ndock = false\ncursor_hook_entries = true\n'
  )
  const literal = "note = '''say \"\"\" hi'''\n[features]\ndock = false\n"
  assert.equal(
    enableCursorHookEntries(literal),
    "note = '''say \"\"\" hi'''\n[features]\ndock = false\ncursor_hook_entries = true\n"
  )
})

test('a comment that mentions the key is not treated as the setting', () => {
  const existing = '[features]\n# cursor_hook_entries = false\n'
  assert.equal(
    enableCursorHookEntries(existing),
    '[features]\n# cursor_hook_entries = false\ncursor_hook_entries = true\n'
  )
})
