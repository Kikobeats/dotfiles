import { test } from 'node:test'
import assert from 'node:assert/strict'
import { enableCursorHookEntries } from './grok.mjs'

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

test('a comment that mentions the key is not treated as the setting', () => {
  const existing = '[features]\n# cursor_hook_entries = false\n'
  assert.equal(
    enableCursorHookEntries(existing),
    '[features]\n# cursor_hook_entries = false\ncursor_hook_entries = true\n'
  )
})
