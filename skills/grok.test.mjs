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

test('a comment that mentions the key is not treated as the setting', () => {
  const existing = '[features]\n# cursor_hook_entries = false\n'
  assert.equal(
    enableCursorHookEntries(existing),
    '[features]\n# cursor_hook_entries = false\ncursor_hook_entries = true\n'
  )
})
