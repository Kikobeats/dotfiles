import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const RULE = readFileSync(join(import.meta.dirname, 'rules', 'branching.md'), 'utf8')
const SETUP = RULE.match(/## Setup[^\n]*\n\n```bash\n([\s\S]*?)\n```/)[1]
const TASK_BRANCH = 'Kikobeats/fix-login'

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const SHELLS = ['bash', 'zsh'].filter(shell => spawnSync(shell, ['-c', 'true']).status === 0)

const setupRunner = shell => cwd => {
  const result = spawnSync(shell, ['-c', SETUP], { cwd, encoding: 'utf8' })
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

for (const shell of SHELLS) {
  const runSetup = setupRunner(shell)

  test(`${shell}: an unused workspace branch made by Orca is replaced by the task branch`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    runSetup(workspace)
    assert.equal(git(workspace, 'branch', '--show-current'), TASK_BRANCH)
    assert.ok(!branches(workspace).includes('datadog'))
  })

  test(`${shell}: a workspace branch behind origin is still replaced, and the task starts from origin`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    commitFile(repo.main, 'second')
    git(repo.main, 'push', '-q', 'origin', 'master')
    runSetup(workspace)
    assert.equal(git(workspace, 'rev-parse', 'HEAD'), git(repo.main, 'rev-parse', 'origin/master'))
    assert.ok(!branches(workspace).includes('datadog'))
  })

  test(`${shell}: a workspace branch with its own commits is kept`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    commitFile(workspace, 'work')
    runSetup(workspace)
    assert.equal(git(workspace, 'branch', '--show-current'), TASK_BRANCH)
    assert.ok(branches(workspace).includes('datadog'))
  })

  test(`${shell}: a workspace branch that tracks the base branch is still unused and replaced`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    git(workspace, 'branch', '-q', '--set-upstream-to', 'origin/master')
    runSetup(workspace)
    assert.ok(!branches(workspace).includes('datadog'))
  })

  test(`${shell}: a workspace branch that tracks a remote branch is kept`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    git(workspace, 'push', '-q', '-u', 'origin', 'datadog')
    runSetup(workspace)
    assert.ok(branches(workspace).includes('datadog'))
  })

  test(`${shell}: the default branch in the main checkout is never deleted`, () => {
    const repo = makeRepo()
    runSetup(repo.main)
    assert.equal(git(repo.main, 'branch', '--show-current'), TASK_BRANCH)
    assert.ok(branches(repo.main).includes('master'))
  })

  test(`${shell}: an unused branch in the main checkout is kept, since Orca did not make it`, () => {
    const repo = makeRepo()
    git(repo.main, 'switch', '-q', '-c', 'scratch')
    runSetup(repo.main)
    assert.ok(branches(repo.main).includes('scratch'))
  })

  test(`${shell}: a detached Orca workspace gets the task branch`, () => {
    const repo = makeRepo()
    const workspace = join(repo.root, 'detached')
    git(repo.main, 'worktree', 'add', '-q', '--detach', workspace, 'origin/master')
    runSetup(workspace)
    assert.equal(git(workspace, 'branch', '--show-current'), TASK_BRANCH)
  })

  test(`${shell}: uncommitted changes travel to the task branch`, () => {
    const repo = makeRepo()
    const workspace = orcaWorkspace(repo)
    writeFileSync(join(workspace, 'first'), 'edited')
    runSetup(workspace)
    assert.equal(git(workspace, 'status', '--porcelain'), 'M first')
    assert.ok(!branches(workspace).includes('datadog'))
  })
}
