import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { installMods, installModsWith, marketplaceDir, MARKETPLACE, MODS } from './mods.mjs'
import { reasonOf } from './plugin-cli.mjs'
import { RETIRED, SKILLS } from './linked-skills.mjs'
import { tempDir } from './temp-dir.mjs'

const recorder = (fail = () => null) => {
  const calls = []
  const run = async (binary, args) => {
    const command = [binary, ...args].join(' ')
    calls.push(command)
    const error = fail(command)
    if (error) throw error
  }
  return { calls, run }
}

const withCode = code => Object.assign(new Error(code), { code })

const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

test('the marketplace is added from this checkout every time, so it never keeps a stale path', async () => {
  const { calls, run } = recorder()
  assert.deepEqual(await installModsWith(run, '/repo/mods'), { status: 'installed open-pr, orca-mail, orca-tabs, pending-panel from /repo/mods' })
  assert.deepEqual(calls, [
    'claude plugin marketplace add /repo/mods',
    `claude plugin install open-pr@${MARKETPLACE}`,
    `claude plugin install orca-mail@${MARKETPLACE}`,
    `claude plugin install orca-tabs@${MARKETPLACE}`,
    `claude plugin install pending-panel@${MARKETPLACE}`
  ])
})

test('a missing claude binary is skipped', async () => {
  const { run } = recorder(() => withCode('ENOENT'))
  assert.deepEqual(await installModsWith(run, '/repo/mods'), { status: 'skipped, claude not on PATH' })
})

test('a failure stops the install and keeps the reason from stderr', async () => {
  const exists = Object.assign(new Error('The command spawned as: ...'), { stderr: 'Marketplace source is not readable\nmore' })
  const { calls, run } = recorder(command => (command.includes('marketplace add') ? exists : null))
  const result = await installModsWith(run, '/repo/mods')
  assert.equal(result.status, 'failed')
  assert.equal(reasonOf(result.error), 'Marketplace source is not readable')
  assert.equal(calls.length, 1)
})

test('the marketplace lists each mod from a relative folder, so edits load without a reinstall', () => {
  const MARKETPLACE_DIR = join(import.meta.dirname, '..', 'mods')
  const marketplace = readJson(join(MARKETPLACE_DIR, '.claude-plugin', 'marketplace.json'))
  assert.equal(marketplace.name, MARKETPLACE)
  assert.deepEqual(marketplace.plugins.map(plugin => plugin.name).sort(), [...MODS].sort())
  for (const { name, source } of marketplace.plugins) {
    assert.equal(source, `./${name}`)
    assert.equal(readJson(join(MARKETPLACE_DIR, name, '.claude-plugin', 'plugin.json')).name, name)
  }
})

test('commands that became mods retire their skill links, so a mod and a skill never share a name', () => {
  for (const name of ['open-pr', 'fork-tab', 'review-claude', 'review-grok']) {
    assert.equal(SKILLS.some(skill => skill.name === name), false, name)
    assert.ok(RETIRED.includes(name), name)
  }
})

const git = (cwd, ...args) => {
  const run = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
}

const repoWithWorktree = (t, { mainHasMods }) => {
  const dir = realpathSync(tempDir('mods-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const main = join(dir, 'main')
  const tree = join(dir, 'tree')
  mkdirSync(main)
  git(main, 'init', '-q', '-b', 'master')
  git(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
  git(main, 'worktree', 'add', '-q', '-b', 'task', tree)
  for (const checkout of mainHasMods ? [main, tree] : [tree]) {
    mkdirSync(join(checkout, 'mods', '.claude-plugin'), { recursive: true })
    writeFileSync(join(checkout, 'mods', '.claude-plugin', 'marketplace.json'), '{}')
  }
  return { main, tree }
}

test('from a worktree, the marketplace points at the main checkout, which outlives the worktree', async t => {
  const { main, tree } = repoWithWorktree(t, { mainHasMods: true })
  assert.deepEqual(await marketplaceDir(tree), { ok: true, dir: join(main, 'mods') })
  assert.deepEqual(await marketplaceDir(main), { ok: true, dir: join(main, 'mods') })
})

test('a worktree never serves mods the main checkout lacks, since it gets deleted', async t => {
  const { main, tree } = repoWithWorktree(t, { mainHasMods: false })
  assert.deepEqual(await marketplaceDir(tree), { ok: false, dir: join(main, 'mods') })
})

test('outside git, the folder itself serves its mods', async t => {
  const dir = realpathSync(tempDir('mods-nogit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'mods', '.claude-plugin'), { recursive: true })
  writeFileSync(join(dir, 'mods', '.claude-plugin', 'marketplace.json'), '{}')
  assert.deepEqual(await marketplaceDir(dir), { ok: true, dir: join(dir, 'mods') })
})

test('a main checkout behind on mods installs the ones it lists and names the rest', async t => {
  const dir = realpathSync(tempDir('mods-behind-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'mods', '.claude-plugin'), { recursive: true })
  const plugins = MODS.filter(mod => mod !== 'orca-mail').map(name => ({ name }))
  writeFileSync(join(dir, 'mods', '.claude-plugin', 'marketplace.json'), JSON.stringify({ plugins }))
  const { calls, run } = recorder()
  const warnings = []
  await installMods({ setOutput: () => {}, setWarning: warning => warnings.push(warning) }, { run, repoDir: dir })
  assert.equal(calls.length, 1 + plugins.length)
  assert.equal(calls.some(call => call.includes('orca-mail')), false)
  assert.match(warnings.join(), /lacks orca-mail;/)
})

test('a failed install warns with the reason, not about missing mods', async t => {
  const dir = realpathSync(tempDir('mods-failed-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'mods', '.claude-plugin'), { recursive: true })
  writeFileSync(join(dir, 'mods', '.claude-plugin', 'marketplace.json'), '{}')
  const { run } = recorder(() => Object.assign(new Error('spawned'), { stderr: 'Marketplace source is not readable' }))
  const warnings = []
  await installMods({ setOutput: () => {}, setWarning: warning => warnings.push(warning) }, { run, repoDir: dir })
  assert.deepEqual(warnings, ['Marketplace source is not readable'])
})
