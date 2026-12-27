import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { ROOT_FLAG } from './orca-root-flag.mjs'

const FOLDER = 'folder:home'

const WORKTREES = [
  { id: 'repo::/root', parentWorktreeId: null },
  { id: 'repo::/child', parentWorktreeId: 'repo::/root' },
  { id: 'repo::/grandchild', parentWorktreeId: 'repo::/child' },
  { id: 'repo::/under-folder', parentWorktreeId: FOLDER }
]

const parentFrom = (t, id) => {
  const bin = mkdtempSync(join(tmpdir(), 'orca-root-'))
  t.after(() => rmSync(bin, { recursive: true }))
  const reply = JSON.stringify({ ok: true, result: { worktrees: WORKTREES } })
  writeFileSync(
    join(bin, 'orca'),
    `#!${process.execPath}
if (process.argv.slice(2).join(' ') !== 'worktree list --limit 10000 --json') process.exit(2)
process.stdout.write(${JSON.stringify(reply)})
`
  )
  chmodSync(join(bin, 'orca'), 0o755)
  const { stdout, stderr } = spawnSync('sh', ['-c', `printf '%s\\n' ${ROOT_FLAG}`], {
    encoding: 'utf8',
    env: { ...process.env, PATH: [bin, process.env.PATH].join(delimiter), ORCA_WORKTREE_ID: id }
  })
  assert.equal(stderr, '')
  return stdout
}

for (const [who, id, parent] of [
  ['the root conversation', 'repo::/root', 'repo::/root'],
  ['an orch', 'repo::/child', 'repo::/root'],
  ['a session two levels down', 'repo::/grandchild', 'repo::/root'],
  ['a conversation in a folder workspace', FOLDER, FOLDER],
  ['a child of a folder workspace', 'repo::/under-folder', FOLDER]
]) {
  test(`the rule's flag puts a workspace started by ${who} directly under the root`, t => {
    assert.equal(parentFrom(t, id), `--parent-worktree\nid:${parent}\n`)
  })
}
