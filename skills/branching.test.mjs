import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const RULE = readFileSync(join(import.meta.dirname, 'rules', 'branching.md'), 'utf8')
const SETUP = RULE.match(/## Setup[^\n]*\n\n```bash\n([\s\S]*?)\n```/)[1]
const TASK_BRANCH = 'Kikobeats/fix-login'

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const SHELLS = ['bash', 'zsh'].filter(shell => spawnSync(shell, ['-c', 'true']).status === 0)

const runIn = (shell, cwd) => spawnSync(shell, ['-c', SETUP], { cwd, encoding: 'utf8' })

const setupRunner = shell => cwd => {
  const result = runIn(shell, cwd)
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(result.stderr, /error|fatal|warning|not found/i)
}

const branches = cwd => git(cwd, 'branch', '--format=%(refname:short)').split('\n')

const commitFile = (cwd, name) => {
  writeFileSync(join(cwd, name), name)
  git(cwd, 'add', name)
  git(cwd, 'commit', '-qm', name)
}

const makeRepo = () => {
  const root = mkdtempSync(join(tmpdir(), 'branching-'))
  const origin = join(root, 'origin.git')
  const main = join(root, 'main')
  git(root, 'init', '-q', '--bare', '-b', 'master', origin)
  git(root, 'clone', '-q', origin, main)
  for (const [key, value] of [
    ['user.name', 'Test'],
    ['user.email', 'test@example.com'],
    ['claude.branchPrefix', 'Kikobeats']
  ]) {
    git(main, 'config', key, value)
  }
  commitFile(main, 'first')
  git(main, 'push', '-q', 'origin', 'master')
  return { root, main }
}

const orcaWorkspace = ({ root, main }, branch = 'datadog') => {
  const workspace = join(root, branch)
  git(main, 'worktree', 'add', '-q', '--no-track', '-b', branch, workspace, 'origin/master')
  return workspace
}

const head = cwd => git(cwd, 'rev-parse', 'HEAD')
const current = cwd => git(cwd, 'branch', '--show-current')
const originHead = repo => git(repo.main, 'rev-parse', 'origin/master')

const advanceOrigin = repo => {
  commitFile(repo.main, 'second')
  git(repo.main, 'push', '-q', 'origin', 'master')
}

for (const shell of SHELLS) {
  const runSetup = setupRunner(shell)

  test(`${shell}: a fresh Orca workspace keeps its branch`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    runSetup(workspace)
    assert.equal(current(workspace), 'datadog')
    assert.ok(!branches(workspace).includes(TASK_BRANCH))
  })

  test(`${shell}: a fresh Orca workspace behind origin is moved up to origin`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    advanceOrigin(repo)
    runSetup(workspace)
    assert.equal(current(workspace), 'datadog')
    assert.equal(head(workspace), originHead(repo))
  })

  test(`${shell}: a workspace branch that tracks the base branch is still fresh`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    git(workspace, 'branch', '-q', '--set-upstream-to', 'origin/master')
    advanceOrigin(repo)
    runSetup(workspace)
    assert.equal(current(workspace), 'datadog')
    assert.equal(head(workspace), originHead(repo))
  })

  test(`${shell}: a workspace branch with unpushed commits stops setup and stays checked out`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    commitFile(workspace, 'work')
    const before = head(workspace)
    const result = runIn(shell, workspace)
    assert.equal(result.status, 1)
    assert.match(result.stdout, /STOP: datadog has unpushed commits/)
    assert.equal(current(workspace), 'datadog')
    assert.equal(head(workspace), before)
  })

  test(`${shell}: running setup again after committing in a fresh workspace keeps the work`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    runSetup(workspace)
    commitFile(workspace, 'work')
    const before = head(workspace)
    assert.equal(runIn(shell, workspace).status, 1)
    assert.equal(current(workspace), 'datadog')
    assert.equal(head(workspace), before)
  })

  test(`${shell}: a main checkout run from a subdirectory is not mistaken for a workspace`, () => {
    const repo = makeRepo()
    git(repo.main, 'switch', '-q', '-c', 'scratch')
    const subdirectory = join(repo.main, 'nested')
    mkdirSync(subdirectory)
    runSetup(subdirectory)
    assert.equal(current(repo.main), TASK_BRANCH)
  })

  test(`${shell}: a fresh workspace run from a subdirectory keeps its branch`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    const subdirectory = join(workspace, 'nested')
    mkdirSync(subdirectory)
    advanceOrigin(repo)
    runSetup(subdirectory)
    assert.equal(current(workspace), 'datadog')
    assert.equal(head(workspace), originHead(repo))
  })

  test(`${shell}: a workspace branch that tracks its own remote branch gets a task branch`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    git(workspace, 'push', '-q', '-u', 'origin', 'datadog')
    runSetup(workspace)
    assert.equal(current(workspace), TASK_BRANCH)
    assert.ok(branches(workspace).includes('datadog'))
  })

  test(`${shell}: the default branch in the main checkout gets a task branch`, () => {
    const repo = makeRepo()
    runSetup(repo.main)
    assert.equal(current(repo.main), TASK_BRANCH)
    assert.ok(branches(repo.main).includes('master'))
  })

  test(`${shell}: the default branch in a linked worktree gets a task branch`, () => {
    const repo = makeRepo()
    const workspace = join(repo.root, 'linked-master')
    git(repo.main, 'switch', '-q', '-c', 'scratch')
    git(repo.main, 'worktree', 'add', '-q', workspace, 'master')
    runSetup(workspace)
    assert.equal(current(workspace), TASK_BRANCH)
  })

  test(`${shell}: an unused branch in the main checkout gets a task branch, since Orca did not make it`, () => {
    const repo = makeRepo()
    git(repo.main, 'switch', '-q', '-c', 'scratch')
    runSetup(repo.main)
    assert.equal(current(repo.main), TASK_BRANCH)
    assert.ok(branches(repo.main).includes('scratch'))
  })

  test(`${shell}: a detached Orca workspace gets a task branch`, () => {
    const repo = makeRepo()
    const workspace = join(repo.root, 'detached')
    git(repo.main, 'worktree', 'add', '-q', '--detach', workspace, 'origin/master')
    runSetup(workspace)
    assert.equal(current(workspace), TASK_BRANCH)
  })

  test(`${shell}: uncommitted changes stay while a fresh workspace moves up to origin`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    writeFileSync(join(workspace, 'first'), 'edited')
    advanceOrigin(repo)
    runSetup(workspace)
    assert.equal(current(workspace), 'datadog')
    assert.equal(head(workspace), originHead(repo))
    assert.equal(git(workspace, 'status', '--porcelain'), 'M first')
  })

  test(`${shell}: uncommitted changes travel to a new task branch`, () => {
    const repo = makeRepo()
    writeFileSync(join(repo.main, 'first'), 'edited')
    runSetup(repo.main)
    assert.equal(current(repo.main), TASK_BRANCH)
    assert.equal(git(repo.main, 'status', '--porcelain'), 'M first')
  })
}
