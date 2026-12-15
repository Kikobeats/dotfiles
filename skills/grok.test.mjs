import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, lstat, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { enableCursorHookEntries, installGrokConfig, replaceFile } from './grok.mjs'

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

test('a multiline dotted value does not take the flag on its next line', () => {
  const existing = 'features.dock = """\nred\n"""\n[models]\nid = "grok"\n'
  const once = enableCursorHookEntries(existing)
  assert.equal(
    once,
    'features.dock = """\nred\n"""\nfeatures.cursor_hook_entries = true\n[models]\nid = "grok"\n'
  )
  assert.equal(enableCursorHookEntries(once), once)
  assert.equal(
    enableCursorHookEntries('"features".dock = """\nred\n"""\n'),
    '"features".dock = """\nred\n"""\nfeatures.cursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries("'features'.dock = '''\nred\n'''\n"),
    "'features'.dock = '''\nred\n'''\nfeatures.cursor_hook_entries = true\n"
  )
})

test('a triple quote after a closed string opens a multiline string', () => {
  const basic = 'prefix = "ok" note = """\n[features]\ndock = false\n"""\n[ui]\nx = 1\n'
  assert.equal(
    enableCursorHookEntries(basic),
    'prefix = "ok" note = """\n[features]\ndock = false\n"""\n[ui]\nx = 1\n\n[features]\ncursor_hook_entries = true\n'
  )
  const literal = "prefix = 'ok' note = '''\n[features]\ndock = false\n'''\n[ui]\nx = 1\n"
  assert.equal(
    enableCursorHookEntries(literal),
    "prefix = 'ok' note = '''\n[features]\ndock = false\n'''\n[ui]\nx = 1\n\n[features]\ncursor_hook_entries = true\n"
  )
})

test('an escaped triple quote inside a dotted value is not where the flag goes', () => {
  const existing = 'features.dock = """\nsay \\"\\"\\"\n"""\n'
  assert.equal(
    enableCursorHookEntries(existing),
    'features.dock = """\nsay \\"\\"\\"\n"""\nfeatures.cursor_hook_entries = true\n'
  )
})

test('a dotted key opened from a string closer does not take the flag inside it', () => {
  const existing = 'note = """\nend """ features.dock = """\nred\n"""\n'
  assert.equal(
    enableCursorHookEntries(existing),
    'note = """\nend """ features.dock = """\nred\n"""\nfeatures.cursor_hook_entries = true\n'
  )
})

test('a quote inside a same-line multiline string does not move the flag', () => {
  const basic = '[features]\ndock = false\nnote = """ " ] " """\n[ui]\nscreen = 1\n'
  assert.equal(
    enableCursorHookEntries(basic),
    '[features]\ndock = false\nnote = """ " ] " """\ncursor_hook_entries = true\n[ui]\nscreen = 1\n'
  )
  const literal = "[features]\ndock = false\nnote = ''' ' ] ' '''\n[-ui]\nx = 1\n"
  assert.equal(
    enableCursorHookEntries(literal),
    "[features]\ndock = false\nnote = ''' ' ] ' '''\ncursor_hook_entries = true\n[-ui]\nx = 1\n"
  )
})

test('numeric, dashed, and comma-quoted headers end the features table', () => {
  assert.equal(
    enableCursorHookEntries('[features]\ndock = false\n[123]\nx = 1\n'),
    '[features]\ndock = false\ncursor_hook_entries = true\n[123]\nx = 1\n'
  )
  assert.equal(
    enableCursorHookEntries('[features]\ndock = false\n[-ui]\nx = 1\n'),
    '[features]\ndock = false\ncursor_hook_entries = true\n[-ui]\nx = 1\n'
  )
  assert.equal(
    enableCursorHookEntries('[features]\ndock = false\n["ui,display"]\nx = 1\n'),
    '[features]\ndock = false\ncursor_hook_entries = true\n["ui,display"]\nx = 1\n'
  )
})

test('a features name inside an array is not a table', () => {
  assert.equal(
    enableCursorHookEntries('items = [\n["features"]\n]\n'),
    'items = [\n["features"]\n]\n\n[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('items = [\n[["features"]]\n]\n'),
    'items = [\n[["features"]]\n]\n\n[features]\ncursor_hook_entries = true\n'
  )
})

test('an array of tables under features still gets the flag', () => {
  assert.equal(
    enableCursorHookEntries('[[features.rules]]\nname = "x"\n'),
    '[[features.rules]]\nname = "x"\n\n[features]\ncursor_hook_entries = true\n'
  )
  assert.throws(() => enableCursorHookEntries('[[features]]\nname = "x"\n'), /array of tables/)
})

test('a dotted array value does not take the flag inside it', () => {
  const existing = 'features.items = [\n"x"\n]\n'
  const once = enableCursorHookEntries(existing)
  assert.equal(once, 'features.items = [\n"x"\n]\nfeatures.cursor_hook_entries = true\n')
  assert.equal(enableCursorHookEntries(once), once)
  assert.equal(
    enableCursorHookEntries('features.items = [\n"x"\n'),
    'features.cursor_hook_entries = true\nfeatures.items = [\n"x"\n'
  )
})

test('an inline flag value is replaced through its end', () => {
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = "not enabled" }\n'),
    'features = { cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries("features = { cursor_hook_entries = 'not enabled' }\n"),
    'features = { cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = [1, 2], dock = false }\n'),
    'features = { cursor_hook_entries = true, dock = false }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = { on = false }, dock = 1 }\n'),
    'features = { cursor_hook_entries = true, dock = 1 }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = """a}b""", dock = 1 }\n'),
    'features = { cursor_hook_entries = true, dock = 1 }\n'
  )
  assert.equal(
    enableCursorHookEntries("features = { cursor_hook_entries = '''a}b''', dock = 1 }\n"),
    'features = { cursor_hook_entries = true, dock = 1 }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = "say \\"x\\"" }\n'),
    'features = { cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { note = "say \\"}\\"", dock = false }\n'),
    'features = { cursor_hook_entries = true, note = "say \\"}\\"", dock = false }\n'
  )
  assert.equal(
    enableCursorHookEntries("features = { note = 'a}', dock = false }\n"),
    "features = { cursor_hook_entries = true, note = 'a}', dock = false }\n"
  )
  assert.equal(
    enableCursorHookEntries('features = { "cursor_hook_entries" = "not enabled" }\n'),
    'features = { cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { note = "a, cursor_hook_entries = false" }\n'),
    'features = { cursor_hook_entries = true, note = "a, cursor_hook_entries = false" }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { dock = false, cursor_hook_entries = false }\n'),
    'features = { dock = false, cursor_hook_entries = true }\n'
  )
  const quotedTrue = "features = { 'cursor_hook_entries' = true }\n"
  assert.equal(enableCursorHookEntries(quotedTrue), quotedTrue)
  assert.throws(
    () => enableCursorHookEntries('features = { cursor_hook_entries = "not }\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('features = { cursor_hook_entries = """not }\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries("features = { cursor_hook_entries = '''not }\n"),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('features = { cursor_hook_entries = [1, 2 }\n'),
    /cannot update safely/
  )
})

test('a datetime space stays inside the inline value', () => {
  assert.equal(
    enableCursorHookEntries('features = { since = 1979-05-27 07:32:00Z }\n'),
    'features = { cursor_hook_entries = true, since = 1979-05-27 07:32:00Z }\n'
  )
  assert.equal(
    enableCursorHookEntries(
      'features = { since = 1979-05-27 07:32:00Z, cursor_hook_entries = false }\n'
    ),
    'features = { since = 1979-05-27 07:32:00Z, cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { since = 1979-05-27 07:32:00-07:00 }\n'),
    'features = { cursor_hook_entries = true, since = 1979-05-27 07:32:00-07:00 }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { since = 1979-05-27 07:32:00+00:00 }\n'),
    'features = { cursor_hook_entries = true, since = 1979-05-27 07:32:00+00:00 }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { since = 1979-05-27 07:32:00 }\n'),
    'features = { cursor_hook_entries = true, since = 1979-05-27 07:32:00 }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { since = 1979-05-27T07:32:00Z }\n'),
    'features = { cursor_hook_entries = true, since = 1979-05-27T07:32:00Z }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { since = 1979-05-27 07:32:00.999999Z }\n'),
    'features = { cursor_hook_entries = true, since = 1979-05-27 07:32:00.999999Z }\n'
  )
})

test('quotes after a multiline closer stay in the string until six', () => {
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = """foo"""" }\n'),
    'features = { cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = """foo""""" }\n'),
    'features = { cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries("features = { cursor_hook_entries = '''foo'''' }\n"),
    'features = { cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries("features = { cursor_hook_entries = '''foo''''' }\n"),
    'features = { cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { note = """foo"""" , cursor_hook_entries = false }\n'),
    'features = { note = """foo"""" , cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries('note = """foo""""\n[features]\ndock = false\n'),
    'note = """foo""""\n[features]\ndock = false\ncursor_hook_entries = true\n'
  )
  assert.throws(
    () => enableCursorHookEntries('features = { cursor_hook_entries = """foo"""""" }\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries("features = { cursor_hook_entries = '''foo'''''' }\n"),
    /cannot update safely/
  )
})

test('a brace in a trailing comment is not the end of the inline table', () => {
  assert.equal(
    enableCursorHookEntries('features = { dock = false } # }\n'),
    'features = { cursor_hook_entries = true, dock = false } # }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { note = "# }", dock = false }\n'),
    'features = { cursor_hook_entries = true, note = "# }", dock = false }\n'
  )
  assert.throws(
    () => enableCursorHookEntries('features = { dock = false # }\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('features = { cursor_hook_entries = """hello } # """\n'),
    /cannot update safely/
  )
})

test('an inline table that is not features is left alone', () => {
  assert.equal(
    enableCursorHookEntries('models = { id = "grok" }\n'),
    'models = { id = "grok" }\n\n[features]\ncursor_hook_entries = true\n'
  )
})

test('a dotted key in an inline table is not the flag', () => {
  assert.equal(
    enableCursorHookEntries('features = { rules.enabled = false, cursor_hook_entries = false }\n'),
    'features = { rules.enabled = false, cursor_hook_entries = true }\n'
  )
  assert.throws(
    () => enableCursorHookEntries('features = { cursor_hook_entries.enabled = false }\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('[features]\ncursor_hook_entries.enabled = false\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('features.cursor_hook_entries.enabled = false\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('[features.cursor_hook_entries]\nenabled = false\n'),
    /cannot update safely/
  )
  assert.throws(
    () =>
      enableCursorHookEntries(
        '[features]\ndock = false\n\n[features.cursor_hook_entries]\nenabled = false\n'
      ),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('[ "features" . "cursor_hook_entries" ]\nenabled = false\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('["features"."cursor\\u005fhook_entries"]\nenabled = false\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('[[features.cursor_hook_entries]]\nenabled = false\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('features = { cursor_hook_entries.rules.enabled = false }\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('[features]\ncursor_hook_entries.rules.enabled = false\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('features.cursor_hook_entries.rules.enabled = false\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('[features.cursor_hook_entries.rules]\nenabled = false\n'),
    /cannot update safely/
  )
  assert.equal(
    enableCursorHookEntries('[features.rules]\nenabled = false\n'),
    '[features.rules]\nenabled = false\n\n[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('[cursor_hook_entries]\nenabled = false\n'),
    '[cursor_hook_entries]\nenabled = false\n\n[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('cursor_hook_entries.enabled = false\n'),
    'cursor_hook_entries.enabled = false\n\n[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('["features.cursor_hook_entries"]\nenabled = false\n'),
    '["features.cursor_hook_entries"]\nenabled = false\n\n[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries("['features'.'cursor\\\\u005fhook_entries']\nenabled = false\n"),
    "['features'.'cursor\\\\u005fhook_entries']\nenabled = false\n\n[features]\ncursor_hook_entries = true\n"
  )
})

test('a basic escape that decodes to the flag is the flag', () => {
  assert.equal(
    enableCursorHookEntries('features = { "cursor\\u005fhook_entries" = false }\n'),
    'features = { cursor_hook_entries = true }\n'
  )
  assert.equal(
    enableCursorHookEntries('["fe\\u0061tures"]\ndock = false\n'),
    '["fe\\u0061tures"]\ndock = false\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('features."cursor\\u005fhook_entries" = false\n'),
    'features.cursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries("features = { 'cursor\\u005fhook_entries' = false }\n"),
    "features = { cursor_hook_entries = true, 'cursor\\u005fhook_entries' = false }\n"
  )
})

test('a multiline inline table value is replaced through its closer', () => {
  assert.equal(
    enableCursorHookEntries('[features]\ncursor_hook_entries = { x = """\na\n""" }\n'),
    '[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('features.cursor_hook_entries = { x = """\na\n""" }\n'),
    'features.cursor_hook_entries = true\n'
  )
  assert.throws(
    () => enableCursorHookEntries('[features]\ncursor_hook_entries = { x = """\na\n'),
    /cannot update safely/
  )
})

test('a multiline array flag is replaced through its closing bracket', () => {
  const section = '[features]\ncursor_hook_entries = [\nfalse\n]\n[ui]\nscreen = 1\n'
  const once = enableCursorHookEntries(section)
  assert.equal(once, '[features]\ncursor_hook_entries = true\n[ui]\nscreen = 1\n')
  assert.equal(enableCursorHookEntries(once), once)
  assert.equal(
    enableCursorHookEntries('features.cursor_hook_entries = [\nfalse\n]\n[models]\nid = "grok"\n'),
    'features.cursor_hook_entries = true\n[models]\nid = "grok"\n'
  )
  assert.equal(
    enableCursorHookEntries('[features]\ncursor_hook_entries = "not enabled"\n'),
    '[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('[features]\ncursor_hook_entries = [1, 2]\n'),
    '[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('[features]\ncursor_hook_entries = [\n"]"\n]\ndock = false\n'),
    '[features]\ncursor_hook_entries = true\ndock = false\n'
  )
  assert.equal(
    enableCursorHookEntries('[features]\ncursor_hook_entries = [\n# ]\nfalse\n]\n'),
    '[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries(
      '[features]\ncursor_hook_entries = [\nfalse\n]\ncursor_hook_entries = false\n'
    ),
    '[features]\ncursor_hook_entries = true\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries(
      '[features]\ncursor_hook_entries = false\ncursor_hook_entries = [\nfalse\n]\n'
    ),
    '[features]\ncursor_hook_entries = true\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('[features]\ncursor_hook_entries = [\nfalse\n]\n"cursor_hook_entries" = """\nalso\n"""\n'),
    '[features]\ncursor_hook_entries = true\ncursor_hook_entries = true\n'
  )
  assert.throws(
    () => enableCursorHookEntries('[features]\ncursor_hook_entries = [\nfalse\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('features.cursor_hook_entries = [\nfalse\n'),
    /cannot update safely/
  )
})

test('a dollar in another inline value stays a dollar', () => {
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = false, note = "$&" }\n'),
    'features = { cursor_hook_entries = true, note = "$&" }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = false, note = "$$" }\n'),
    'features = { cursor_hook_entries = true, note = "$$" }\n'
  )
})

test('a trailing comment does not count as the inline flag', () => {
  assert.equal(
    enableCursorHookEntries('features = { dock = false } # { cursor_hook_entries = true\n'),
    'features = { cursor_hook_entries = true, dock = false } # { cursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { cursor_hook_entries = false } # leave this\n'),
    'features = { cursor_hook_entries = true } # leave this\n'
  )
})

test('an inline flag is only the key, not a longer name or a string', () => {
  assert.equal(
    enableCursorHookEntries('features = { my_cursor_hook_entries = false }\n'),
    'features = { cursor_hook_entries = true, my_cursor_hook_entries = false }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { note = "cursor_hook_entries = false" }\n'),
    'features = { cursor_hook_entries = true, note = "cursor_hook_entries = false" }\n'
  )
  assert.equal(
    enableCursorHookEntries('features = { my_cursor_hook_entries = true, cursor_hook_entries = false }\n'),
    'features = { my_cursor_hook_entries = true, cursor_hook_entries = true }\n'
  )
})

test('an unclosed dotted value does not take the flag on its next line', () => {
  assert.equal(
    enableCursorHookEntries('features.dock = """\nstill open\n'),
    'features.cursor_hook_entries = true\nfeatures.dock = """\nstill open\n'
  )
  assert.equal(
    enableCursorHookEntries('theme = "dark"\nfeatures.dock = """\nstill open\n'),
    'theme = "dark"\nfeatures.cursor_hook_entries = true\nfeatures.dock = """\nstill open\n'
  )
})

test('a multiline dotted flag is replaced instead of written inside the string', () => {
  const existing = 'features.cursor_hook_entries = """\nfalse\n"""\n[models]\nid = "grok"\n'
  const once = enableCursorHookEntries(existing)
  assert.equal(once, 'features.cursor_hook_entries = true\n[models]\nid = "grok"\n')
  assert.equal(enableCursorHookEntries(once), once)
  assert.equal(
    enableCursorHookEntries('features.cursor_hook_entries = """\nfalse\n""" # was a string\n'),
    'features.cursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('"features"."cursor_hook_entries" = \'\'\'\nfalse\n\'\'\'\n'),
    'features.cursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries("'features'.'cursor_hook_entries' = \"\"\"\nfalse\n\"\"\"\n"),
    'features.cursor_hook_entries = true\n'
  )
})

test('a multiline flag in the features table is replaced instead of duplicated', () => {
  const existing = '[features]\n  cursor_hook_entries = """\nfalse\n"""\n[ui]\nscreen = 1\n'
  const once = enableCursorHookEntries(existing)
  assert.equal(once, '[features]\n  cursor_hook_entries = true\n[ui]\nscreen = 1\n')
  assert.equal(enableCursorHookEntries(once), once)
  assert.equal(
    enableCursorHookEntries('[features]\n"cursor_hook_entries" = \'\'\'\nfalse\n\'\'\'\n'),
    '[features]\ncursor_hook_entries = true\n'
  )
})

test('every copy of a multiline flag is set', () => {
  const dotted =
    'features.cursor_hook_entries = """\nfalse\n"""\nfeatures.cursor_hook_entries = """\nalso\n"""\n'
  assert.equal(
    enableCursorHookEntries(dotted),
    'features.cursor_hook_entries = true\nfeatures.cursor_hook_entries = true\n'
  )
  const mixed = 'features.cursor_hook_entries = false\nfeatures.cursor_hook_entries = """\nalso\n"""\n'
  assert.equal(
    enableCursorHookEntries(mixed),
    'features.cursor_hook_entries = true\nfeatures.cursor_hook_entries = true\n'
  )
  const section = '[features]\ncursor_hook_entries = false\n"cursor_hook_entries" = """\nalso\n"""\n[ui]\nx = 1\n'
  assert.equal(
    enableCursorHookEntries(section),
    '[features]\ncursor_hook_entries = true\ncursor_hook_entries = true\n[ui]\nx = 1\n'
  )
})

test('an unclosed or trailing multiline flag is rejected', () => {
  assert.throws(
    () => enableCursorHookEntries('features.cursor_hook_entries = """\nfalse\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('features.cursor_hook_entries = """\nx\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('[features]\ncursor_hook_entries = """\nfalse\n'),
    /cannot update safely/
  )
  assert.throws(
    () => enableCursorHookEntries('features.cursor_hook_entries = """\nfalse\n""" dock = 1\n'),
    /cannot update safely/
  )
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

test('a quoted or spaced table header ends the features section', () => {
  assert.equal(
    enableCursorHookEntries('[features]\ndock = false\n["ui"]\nscreen = 1\n'),
    '[features]\ndock = false\ncursor_hook_entries = true\n["ui"]\nscreen = 1\n'
  )
  assert.equal(
    enableCursorHookEntries("[features]\ndock = false\n['ui']\nscreen = 1\n"),
    "[features]\ndock = false\ncursor_hook_entries = true\n['ui']\nscreen = 1\n"
  )
  assert.equal(
    enableCursorHookEntries('[features]\ndock = false\n[ ui ]\nscreen = 1\n'),
    '[features]\ndock = false\ncursor_hook_entries = true\n[ ui ]\nscreen = 1\n'
  )
  assert.equal(
    enableCursorHookEntries('[features]\ndock = false\n[["ui"]]\nname = "x"\n'),
    '[features]\ndock = false\ncursor_hook_entries = true\n[["ui"]]\nname = "x"\n'
  )
})

test('a bracket in a comment or a string does not open an array', () => {
  const comment = '[features]\ndock = false # [\n["ui"]\nscreen = 1\n'
  assert.equal(
    enableCursorHookEntries(comment),
    '[features]\ndock = false # [\ncursor_hook_entries = true\n["ui"]\nscreen = 1\n'
  )
  const quoted = '[features]\nnote = "["\n["ui"]\nscreen = 1\n'
  assert.equal(
    enableCursorHookEntries(quoted),
    '[features]\nnote = "["\ncursor_hook_entries = true\n["ui"]\nscreen = 1\n'
  )
  const escaped = '[features]\nnote = "say \\" ["\n["ui"]\nscreen = 1\n'
  assert.equal(
    enableCursorHookEntries(escaped),
    '[features]\nnote = "say \\" ["\ncursor_hook_entries = true\n["ui"]\nscreen = 1\n'
  )
})

test('an array element on its own line does not end the features table', () => {
  const quoted = '[features]\ndock = false\nitems = [\n["red"]\n]\n[ui]\n'
  assert.equal(
    enableCursorHookEntries(quoted),
    '[features]\ndock = false\nitems = [\n["red"]\n]\ncursor_hook_entries = true\n[ui]\n'
  )
  const literal = "[features]\nitems = [\n['red']\n]\n"
  assert.equal(
    enableCursorHookEntries(literal),
    "[features]\nitems = [\n['red']\n]\ncursor_hook_entries = true\n"
  )
  const bare = '[features]\nitems = [\n[true]\n]\n'
  assert.equal(enableCursorHookEntries(bare), '[features]\nitems = [\n[true]\n]\ncursor_hook_entries = true\n')
})

test('an array element is not the first table, so a later dotted key stays one table', () => {
  const existing = 'items = [\n["red"]\n]\nfeatures.dock = false\n'
  assert.equal(
    enableCursorHookEntries(existing),
    'items = [\n["red"]\n]\nfeatures.dock = false\nfeatures.cursor_hook_entries = true\n'
  )
})

test('a quoted key is updated in place', () => {
  assert.equal(
    enableCursorHookEntries('[features]\n"cursor_hook_entries" = false\n'),
    '[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries("[features]\n'cursor_hook_entries' = false\n"),
    '[features]\ncursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries('features."cursor_hook_entries" = false\n'),
    'features.cursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries("\"features\".'cursor_hook_entries' = false\n"),
    'features.cursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries("'features'.cursor_hook_entries = false\n"),
    'features.cursor_hook_entries = true\n'
  )
  assert.equal(
    enableCursorHookEntries("features = { 'cursor_hook_entries' = false }\n"),
    'features = { cursor_hook_entries = true }\n'
  )
  const inline = enableCursorHookEntries('"features" = { dock = false }\n')
  assert.equal(inline, '"features" = { cursor_hook_entries = true, dock = false }\n')
  assert.equal(enableCursorHookEntries(inline), inline)
})

test('a quoted features name beside another dotted key is the same table', () => {
  const existing = '"features".dock = false\n'
  const once = enableCursorHookEntries(existing)
  assert.equal(once, '"features".dock = false\nfeatures.cursor_hook_entries = true\n')
  assert.equal(enableCursorHookEntries(once), once)
  assert.equal(
    enableCursorHookEntries("'features'.dock = false\n"),
    "'features'.dock = false\nfeatures.cursor_hook_entries = true\n"
  )
})

test('a quoted array of features tables is refused', () => {
  assert.throws(() => enableCursorHookEntries('[["features"]]\nname = "x"\n'), /array of tables/)
  assert.throws(() => enableCursorHookEntries("[['features']]\nname = 'x'\n"), /array of tables/)
})

test('a features value that is not an inline table is refused', () => {
  assert.throws(() => enableCursorHookEntries('features = false\n'), /cannot update safely/)
  assert.throws(() => enableCursorHookEntries('"features" = false\n'), /cannot update safely/)
  assert.throws(() => enableCursorHookEntries("'features' = []\n"), /cannot update safely/)
})

test('a header inside a literal multiline string is not edited', () => {
  const existing = "note = '''\n[features]\ndock = false\n'''\n[ui]\nx = 1\n"
  assert.equal(
    enableCursorHookEntries(existing),
    "note = '''\n[features]\ndock = false\n'''\n[ui]\nx = 1\n\n[features]\ncursor_hook_entries = true\n"
  )
})

test('a bracket inside a literal string does not open an array', () => {
  const multiline = "[features]\nnote = '''['''\n['ui']\nscreen = 1\n"
  assert.equal(
    enableCursorHookEntries(multiline),
    "[features]\nnote = '''['''\ncursor_hook_entries = true\n['ui']\nscreen = 1\n"
  )
  const quoted = "[features]\nnote = '['\n['ui']\nscreen = 1\n"
  assert.equal(
    enableCursorHookEntries(quoted),
    "[features]\nnote = '['\ncursor_hook_entries = true\n['ui']\nscreen = 1\n"
  )
})

test('a basic triple quote inside a literal string does not hide the next table', () => {
  const existing = "note = 'say \"\"\" hello'\n[features]\ndock = false\n"
  assert.equal(
    enableCursorHookEntries(existing),
    "note = 'say \"\"\" hello'\n[features]\ndock = false\ncursor_hook_entries = true\n"
  )
})

test('a line inside a multiline string is not a later table', () => {
  const existing = '[features]\nnote = """\nx [ui]\n"""\ndock = false\n'
  assert.equal(
    enableCursorHookEntries(existing),
    '[features]\nnote = """\nx [ui]\n"""\ndock = false\ncursor_hook_entries = true\n'
  )
})

test('a string opened on the closer hides the next header', () => {
  const existing = 'note = """\nend """ next = """\n[features]\ndock = false\n"""\n[ui]\nx = 1\n'
  assert.equal(
    enableCursorHookEntries(existing),
    'note = """\nend """ next = """\n[features]\ndock = false\n"""\n[ui]\nx = 1\n\n[features]\ncursor_hook_entries = true\n'
  )
})

test('an escaped quote does not end a basic string', () => {
  const existing = 'note = "foo \\" """\n[features]\ndock = false\n'
  assert.equal(
    enableCursorHookEntries(existing),
    'note = "foo \\" """\n[features]\ndock = false\ncursor_hook_entries = true\n'
  )
})

test('an escaped triple quote does not end a basic multiline string', () => {
  const line = 'path = \\"""'
  const existing = `note = """\n${line}\n[features]\ndock = false\n"""\n[ui]\nx = 1\n`
  assert.equal(
    enableCursorHookEntries(existing),
    `note = """\n${line}\n[features]\ndock = false\n"""\n[ui]\nx = 1\n\n[features]\ncursor_hook_entries = true\n`
  )
})

test('a backslash does not keep a literal multiline string open', () => {
  const existing = "note = '''\nsay \\'''\n[features]\ndock = false\n"
  assert.equal(
    enableCursorHookEntries(existing),
    "note = '''\nsay \\'''\n[features]\ndock = false\ncursor_hook_entries = true\n"
  )
})

test('a byte-order mark is removed and the features table is still the one edited', () => {
  assert.equal(
    enableCursorHookEntries('\uFEFF[features]\ndock = false\n'),
    '[features]\ndock = false\ncursor_hook_entries = true\n'
  )
})

test('windows newlines stay windows newlines', () => {
  assert.equal(
    enableCursorHookEntries('[features]\r\ndock = false\r\n'),
    '[features]\r\ndock = false\r\ncursor_hook_entries = true\r\n'
  )
})

test('replaceFile creates a missing file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grok-config-'))
  try {
    const file = join(dir, 'fresh.toml')
    await replaceFile(file, 'new\n')
    assert.equal(await readFile(file, 'utf8'), 'new\n')
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('a failed write still reports the write error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grok-config-'))
  const locked = join(dir, 'locked')
  await mkdir(locked, { mode: 0o500 })
  try {
    await assert.rejects(replaceFile(join(locked, 'config.toml'), 'new\n'), { code: 'EACCES' })
  } finally {
    await chmod(locked, 0o700)
    await rm(dir, { recursive: true })
  }
})

test('replaceFile leaves a broken symlink in place', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grok-config-'))
  try {
    const link = join(dir, 'config.toml')
    await symlink(join(dir, 'missing.toml'), link)
    await assert.rejects(replaceFile(link, 'new\n'), { code: 'ENOENT' })
    assert.equal((await lstat(link)).isSymbolicLink(), true)
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('a missing config file is created, and an unchanged one is not rewritten', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grok-config-'))
  const file = join(dir, 'config.toml')
  const logs = []
  const original = console.log
  console.log = (...args) => logs.push(args.join(' '))
  try {
    await installGrokConfig({ path: file })
    assert.equal(await readFile(file, 'utf8'), '[features]\ncursor_hook_entries = true\n')
    assert.ok(logs.some(line => line.includes('cursor_hook_entries = true')))
    const past = new Date('2020-01-01T00:00:00Z')
    await utimes(file, past, past)
    await installGrokConfig({ path: file })
    assert.equal((await stat(file)).mtimeMs, past.getTime())
  } finally {
    console.log = original
    await rm(dir, { recursive: true })
  }
})

test('a config under the home directory is reported with a tilde', async () => {
  const file = join(homedir(), '.grok', `loop-review-${process.pid}.toml`)
  let title = ''
  try {
    await installGrokConfig({
      path: file,
      task: async (name, fn) => {
        title = name
        await fn({ setOutput() {} })
      }
    })
    assert.match(title, /~\/\.grok\/loop-review-/)
  } finally {
    await rm(file, { force: true })
  }
})

test('a caller-supplied task receives the step', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grok-config-'))
  const file = join(dir, 'config.toml')
  try {
    let title = ''
    await installGrokConfig({
      path: file,
      task: async (name, fn) => {
        title = name
        await fn({ setOutput() {} })
      }
    })
    assert.match(title, /config\.toml/)
    assert.equal(await readFile(file, 'utf8'), '[features]\ncursor_hook_entries = true\n')
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('a path that is not a missing file is not treated as an empty config', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grok-config-'))
  try {
    await assert.rejects(installGrokConfig({ path: dir }), { code: 'EISDIR' })
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('a config the editor refuses is left unchanged and setup continues', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'grok-config-'))
  const file = join(dir, 'config.toml')
  const original = '[[features]]\nname = "x"\n'
  await writeFile(file, original)
  let warning = ''
  try {
    await installGrokConfig({
      path: file,
      task: async (_name, fn) => {
        await fn({
          setOutput() {},
          setWarning(message) {
            warning = String(message)
          }
        })
      }
    })
    assert.match(warning, /array of tables/)
    assert.equal(await readFile(file, 'utf8'), original)
  } finally {
    await rm(dir, { recursive: true })
  }
})
