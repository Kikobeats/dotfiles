import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { SKILLS } from '../linked-skills.mjs'
import { openPullRequest, targetOfText } from './open-pr.mjs'

const GITHUB = 'https://github.com/Kikobeats/dotfiles/pull/27'
const GITLAB = 'https://gitlab.com/microlink/api/-/merge_requests/2097'
const GITHUB_ORIGIN = 'git@github.com:Kikobeats/dotfiles.git'
const GITLAB_ORIGIN = 'git@gitlab.com:microlink/api.git'
const START = join(import.meta.dirname, 'start.mjs')

const open = (over = {}) => {
  const opened = []
  const result = openPullRequest({
    checkout: () => ({ tree: '/repo', origin: GITHUB_ORIGIN }),
    pull: () => assert.fail('pull request read'),
    browse: url => opened.push(url),
    ...over
  })
  return { result, opened }
}

test('/open-pr is linked from this repo and never puts the arguments in a shell command', () => {
  const skill = SKILLS.find(({ name }) => name === 'open-pr')
  assert.equal(skill.source, import.meta.dirname)
  const body = readFileSync(join(skill.source, 'SKILL.md'), 'utf8')
  assert.match(body, /^name: open-pr$/m)
  assert.match(body, /^disable-model-invocation: true$/m)
  assert.doesNotMatch(body, /!`/, 'no preprocessed shell command')
  const commands = [...body.matchAll(/`([^`\n]*)`/g)].map(([, code]) => code)
  assert.ok(commands.includes('node "${CLAUDE_SKILL_DIR}/start.mjs"'))
  for (const code of commands) assert.doesNotMatch(code, /\$ARGUMENTS/, code)
  assert.match(body, /<open-pr-target>\n\$ARGUMENTS\n<\/open-pr-target>/)
})

test('a pull request url opens as given, without reading git or the forge', () => {
  for (const url of [GITHUB, GITLAB, `${GITHUB}/files#diff-1`, `${GITHUB}?x=1&y=2`]) {
    const { result, opened } = open({ target: url, checkout: () => assert.fail('checkout read') })
    assert.deepEqual(result, { ok: true, message: `Opened ${url}` })
    assert.deepEqual(opened, [url])
  }
})

test('no target opens the pull request of this branch, on github and gitlab', () => {
  for (const [origin, forge, url] of [[GITHUB_ORIGIN, 'github', GITHUB], [GITLAB_ORIGIN, 'gitlab', GITLAB]]) {
    const asked = []
    const { result, opened } = open({
      checkout: () => ({ tree: '/repo', origin }),
      pull: spec => asked.push(spec) && { url }
    })
    assert.deepEqual(asked, [{ forge, target: null, tree: '/repo' }])
    assert.deepEqual(result, { ok: true, message: `Opened ${url}` })
    assert.deepEqual(opened, [url])
  }
})

test('a number opens that pull request of this repo', () => {
  const asked = []
  const { result, opened } = open({ target: '27', pull: spec => asked.push(spec) && { url: GITHUB } })
  assert.deepEqual(asked, [{ forge: 'github', target: '27', tree: '/repo' }])
  assert.equal(result.message, `Opened ${GITHUB}`)
  assert.deepEqual(opened, [GITHUB])
})

test('anything else is refused before the browser or a command sees it', () => {
  for (const target of ['https://github.com/Kikobeats/dotfiles', '/Applications/Calculator.app', '-a', '27abc', 'file:///etc/passwd', '$(open', 'http://github.com/a/b/pull/1']) {
    const { result, opened } = open({ target, checkout: () => assert.fail('checkout read') })
    assert.deepEqual(result, { ok: false, message: `${target} is not a pull request url or number` })
    assert.deepEqual(opened, [])
  }
})

test('every failure says why, opens nothing, and never prints origin credentials', () => {
  const cases = [
    [{ checkout: () => { throw new Error('fatal: not a git repository') } }, 'not in a git checkout with an origin remote: fatal: not a git repository'],
    [{ checkout: () => ({ tree: '/repo', origin: 'https://user:s3cr3t@bitbucket.org/a/b.git' }) }, 'origin is not on github.com or gitlab.com'],
    [{ checkout: () => ({ tree: '/repo', origin: 'https://user:p@ss@bitbucket.org/a/b.git' }) }, 'origin is not on github.com or gitlab.com'],
    [{ pull: () => ({ url: '/Applications/Calculator.app' }) }, 'github gave no pull request url'],
    [{ pull: () => { throw new Error('no pull requests found for branch "master"') } }, 'cannot read the pull request: no pull requests found for branch "master"']
  ]
  for (const [over, message] of cases) {
    const { result, opened } = open(over)
    assert.deepEqual(result, { ok: false, message })
    assert.deepEqual(opened, [])
  }
  const { result } = open({ target: GITHUB, browse: () => { throw new Error('no browser') } })
  assert.deepEqual(result, { ok: false, message: `cannot open ${GITHUB}: no browser` })
})

test('the target text is one word, or none', () => {
  assert.deepEqual(targetOfText(''), { ok: true, target: null })
  assert.deepEqual(targetOfText('\n  27\n'), { ok: true, target: '27' })
  assert.deepEqual(targetOfText('27 28'), { ok: false, message: 'pass one pull request, a url or a number' })
})

const sandbox = t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'open-pr-')))
  t.after(() => rmSync(dir, { recursive: true }))
  const bin = join(dir, 'bin')
  const browsed = join(dir, 'browsed')
  mkdirSync(bin)
  const fake = (name, body) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  for (const name of ['gh', 'glab']) fake(name, `echo "unexpected ${name} $*" >&2; exit 9`)
  for (const name of ['open', 'xdg-open']) fake(name, `printf '%s\\n' "$@" >> '${browsed}'`)
  const checkout = (name, remote) => {
    const tree = join(dir, name)
    mkdirSync(tree)
    spawnSync('git', ['-C', tree, 'init', '-q', '-b', 'fix-login'])
    if (remote) spawnSync('git', ['-C', tree, 'remote', 'add', 'origin', remote])
    return tree
  }
  let files = 0
  const run = (cwd, target) => {
    const args = [START]
    if (target !== undefined) {
      const file = join(dir, `target-${files++}.txt`)
      writeFileSync(file, target)
      args.push('--target-file', file)
    }
    const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
    if (target !== undefined) assert.equal(existsSync(args[2]), false, 'target file is removed')
    return result
  }
  const opened = () => (existsSync(browsed) ? readFileSync(browsed, 'utf8').split('\n').filter(Boolean) : [])
  return { dir, fake, checkout, run, opened }
}

test('/open-pr with no argument opens this branch pull request through gh and glab', t => {
  const { fake, checkout, run, opened } = sandbox(t)
  fake('gh', `[ "$*" = "pr view --json url,state,headRefName,isCrossRepository" ] || exit 9; echo '{"url":"${GITHUB}","state":"MERGED","headRefName":"fix-login","isCrossRepository":false}'`)
  fake('glab', `[ "$*" = "mr view --output json" ] || exit 9; echo '{"web_url":"${GITLAB}","state":"opened"}'`)
  const hub = run(checkout('hub', GITHUB_ORIGIN))
  assert.deepEqual([hub.status, hub.stdout, hub.stderr], [0, `Opened ${GITHUB}\n`, ''])
  const lab = run(checkout('lab', GITLAB_ORIGIN), '\n')
  assert.deepEqual([lab.status, lab.stdout, lab.stderr], [0, `Opened ${GITLAB}\n`, ''])
  assert.deepEqual(opened(), [GITHUB, GITLAB])
})

test('/open-pr <number> asks gh for that pull request', t => {
  const { fake, checkout, run, opened } = sandbox(t)
  fake('gh', `[ "$*" = "pr view 27 --json url,state,headRefName,isCrossRepository" ] || exit 9; echo '{"url":"${GITHUB}","state":"OPEN"}'`)
  const result = run(checkout('hub', GITHUB_ORIGIN), '27\n')
  assert.equal(result.stdout, `Opened ${GITHUB}\n`)
  assert.deepEqual(opened(), [GITHUB])
})

test('/open-pr <url> opens it whole from anywhere, shell characters included', t => {
  const { dir, run, opened } = sandbox(t)
  const withQuery = `${GITLAB}?tab=files&view=parallel`
  for (const url of [GITLAB, withQuery]) {
    const result = run(dir, url)
    assert.deepEqual([result.status, result.stdout, result.stderr], [0, `Opened ${url}\n`, ''])
  }
  assert.deepEqual(opened(), [GITLAB, withQuery])
})

test('/open-pr returns as soon as the opener exits, even when it leaves a process behind', t => {
  const { dir, fake, run } = sandbox(t)
  for (const name of ['open', 'xdg-open']) fake(name, 'sleep 5 &')
  const started = Date.now()
  const result = run(dir, GITHUB)
  assert.equal(result.stdout, `Opened ${GITHUB}\n`)
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started}ms`)
})

test('/open-pr stops with one line and opens nothing when it cannot', t => {
  const { dir, fake, checkout, run, opened } = sandbox(t)
  fake('gh', `echo 'no pull requests found for branch "fix-login"' >&2; exit 1`)
  const cases = [
    [run(checkout('hub', GITHUB_ORIGIN)), 'open-pr: cannot read the pull request: no pull requests found for branch "fix-login"'],
    [run(checkout('bare')), /^open-pr: not in a git checkout with an origin remote: /],
    [run(dir), /^open-pr: not in a git checkout with an origin remote: /],
    [run(dir, '27 28'), 'open-pr: pass one pull request, a url or a number'],
    [run(dir, '$(open /Applications/Calculator.app)'), 'open-pr: pass one pull request, a url or a number'],
    [run(dir, '27;open'), 'open-pr: 27;open is not a pull request url or number'],
    [run(dir, 'https://example.com'), 'open-pr: https://example.com is not a pull request url or number'],
    [spawnSync(process.execPath, [START, '--target-file', join(dir, 'missing.txt')], { cwd: dir, encoding: 'utf8' }), /^open-pr: cannot read the target file: ENOENT/],
    [spawnSync(process.execPath, [START, '--target-file', dir], { cwd: dir, encoding: 'utf8' }), /^open-pr: cannot read the target file: EISDIR/],
    [spawnSync(process.execPath, [START, '27'], { cwd: dir, encoding: 'utf8' }), /^open-pr: usage: start\.mjs \[--target-file <path>\]: /]
  ]
  for (const [result, line] of cases) {
    assert.equal(result.status, 1)
    assert.equal(result.stderr, '')
    assert.equal(result.stdout.trim().includes('\n'), false, result.stdout)
    if (line instanceof RegExp) assert.match(result.stdout, line)
    else assert.equal(result.stdout, `${line}\n`)
  }
  assert.deepEqual(opened(), [])
})
