import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { describe, expect, mock, test } from 'claude-code/testing'

import { openUrlArgv } from './hooks/opener'
import { createCallOf } from './hooks/created'

const GITHUB = 'https://github.com/kikobeats/dotfiles/pull/27'
const GITLAB = 'https://gitlab.com/microlink/api/-/merge_requests/2097'
const OTHER_REPO = 'https://github.com/acme/app/pull/9'
const GITHUB_ORIGIN = 'git@github.com:Kikobeats/dotfiles.git'
const GITLAB_ORIGIN = 'git@gitlab.com:microlink/api.git'

type Reply = { exitCode?: number; stdout?: string; stderr?: string }
type Host = {
  origin?: string | null
  upstream?: string
  branch?: string
  branchAfterCommand?: string
  reflog?: string[]
  mergedInto?: string
  baseWithDefault?: string
  cannotListRemotes?: boolean
  bash?: Reply
  missing?: string[]
  forge?: (argv: readonly string[]) => Reply
  browser?: Reply
}

const TYPED = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } } as const

const run = ($: Engine, args: string) => $.command.run({ command: 'open-pr', args, ...TYPED })

const unexpected = (argv: readonly string[]): Reply => ({ exitCode: 9, stderr: `unexpected ${argv.join(' ')}` })

const remoteListing = ({ origin, upstream }: Host): string =>
  Object.entries({ origin, upstream })
    .filter(([, url]) => url)
    .flatMap(([name, url]) => [`${name}\t${url} (fetch)`, `${name}\t${url} (push)`])
    .join('\n')

const CREATED_AT = 'a'.repeat(40)
const RECORDED_AT = 1_000
const TIMED_ENTRY = /^(\w+)@(\d+) (.*)$/

const reflogLines = (entries: string[]): string =>
  entries
    .map((entry, index) => {
      const [, commit, time, subject] = entry.match(TIMED_ENTRY) ?? []
      if (commit) return `${commit} fix-login@{${time}} ${subject}`
      const split = entry.indexOf(' ')
      return `${entry.slice(0, split)} fix-login@{${RECORDED_AT + entries.length - 1 - index}} ${entry.slice(split + 1)}`
    })
    .join('\n')
const BRANCHED_FROM = 'b'.repeat(40)

const replyTo = (host: Host, argv: string[], hasCommandRun: boolean): Reply => {
  const [cmd] = argv
  if (cmd === 'git' && argv[1] === 'branch') {
    const branch = hasCommandRun ? (host.branchAfterCommand ?? host.branch) : host.branch
    return { stdout: `${branch ?? 'fix-login'}\n` }
  }
  if (cmd === 'git' && argv[1] === 'rev-parse') return { stdout: `${hasCommandRun ? CREATED_AT : BRANCHED_FROM}\n` }
  if (cmd === 'git' && argv[1] === 'for-each-ref') {
    if (host.cannotListRemotes) return { exitCode: 128, stderr: 'fatal: bad object' }
    return { stdout: 'refs/remotes/origin/HEAD\nrefs/remotes/origin/master\nrefs/remotes/origin/feat\n' }
  }
  if (cmd === 'git' && argv[1] === 'merge-base' && argv[2] === '--is-ancestor') {
    const [, , , older, newer] = argv
    const isRecordMerged = older === CREATED_AT && newer === host.mergedInto
    const isBaseBeforeRecord = older === BRANCHED_FROM && newer === CREATED_AT
    return { exitCode: isRecordMerged || isBaseBeforeRecord ? 0 : 1 }
  }
  if (cmd === 'git' && argv[1] === 'merge-base') return { stdout: `${host.baseWithDefault ?? BRANCHED_FROM}\n` }
  if (cmd === 'git' && argv[1] === 'reflog') return { stdout: `${reflogLines(host.reflog ?? [`${CREATED_AT} commit: work`])}\n` }
  if (cmd === 'git') {
    return host.origin === undefined
      ? { exitCode: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' }
      : { stdout: `${remoteListing(host)}\n` }
  }
  if (cmd === 'gh' || cmd === 'glab') return (host.forge ?? unexpected)(argv)
  return host.browser ?? {}
}

const stubHost = (on: On) => {
  mock.store(on)
  let host: Host = {}
  let ran: string[][] = []
  let hasCommandRun = false
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    ran.push(argv)
    if (host.missing?.includes(argv[0] ?? '')) return { deny: `spawn ${argv[0]} ENOENT` }
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false, ...replyTo(host, argv, hasCommandRun) } }
  })
  on('tool.call', { tool: 'Bash' }, () => {
    hasCommandRun = true
    const { exitCode = 0, stdout = '', stderr = '' } = host.bash ?? {}
    return { result: { stdout, stderr, interrupted: false }, ...(exitCode === 0 ? {} : { isError: true as const }) }
  })
  return (next: Host) => {
    host = next
    ran = []
    hasCommandRun = false
    return () => ran
  }
}

const bash = ($: Engine, command: string, agentId?: string) =>
  $.tool.call({ tool: 'Bash', command, ...(agentId ? { agentId } : {}) })

const openPr = async ($: Engine, args = '') => (await run($, args)).text

const browsed = (ran: string[][]) => ran.filter(([cmd]) => cmd === 'sh')

describe('/open-pr', () => {
  test('answers for the person alone, so the model never runs', async ($, on) => {
    const use = stubHost(on)
    use({})
    const answer = await run($, GITHUB)
    expect(answer.isTextDisplayOnly).toBe(true)
    expect(answer.context ?? []).toEqual([])
  })

  test('a pull request url opens as given, without reading git or the forge', async ($, on) => {
    const use = stubHost(on)
    for (const url of [GITHUB, GITLAB, `${GITHUB}/files#diff-1`, `${GITHUB}?x=1&y=$(id)`]) {
      const ran = use({})
      expect(await openPr($, url)).toBe(`Opened ${url}`)
      expect(ran()).toEqual([openUrlArgv(url)])
    }
  })

  test('no argument opens the pull request of this branch, on github and gitlab', async ($, on) => {
    const use = stubHost(on)
    const cases = [
      { origin: GITHUB_ORIGIN, view: ['gh', 'pr', 'view', '--json', 'url'], stdout: JSON.stringify({ url: GITHUB }), url: GITHUB },
      { origin: GITLAB_ORIGIN, view: ['glab', 'mr', 'view', '--output', 'json'], stdout: JSON.stringify({ web_url: GITLAB }), url: GITLAB },
      { origin: 'git@github.com:/Kikobeats/dotfiles.git', view: ['gh', 'pr', 'view', '--json', 'url'], stdout: JSON.stringify({ url: GITHUB }), url: GITHUB },
      { origin: 'ssh://git@github.com:22/Kikobeats/dotfiles.git', view: ['gh', 'pr', 'view', '--json', 'url'], stdout: JSON.stringify({ url: GITHUB }), url: GITHUB }
    ]
    for (const { origin, view, stdout, url } of cases) {
      const ran = use({ origin, forge: argv => (argv.join(' ') === view.join(' ') ? { stdout } : unexpected(argv)) })
      expect(await openPr($)).toBe(`Opened ${url}`)
      expect(ran()).toEqual([['git', 'remote', '-v'], view, openUrlArgv(url)])
    }
  })

  test('a number asks the forge for that pull request', async ($, on) => {
    const use = stubHost(on)
    const ran = use({
      origin: GITHUB_ORIGIN,
      forge: argv => (argv.join(' ') === 'gh pr view 27 --json url' ? { stdout: JSON.stringify({ url: GITHUB }) } : unexpected(argv))
    })
    expect(await openPr($, ' 27 ')).toBe(`Opened ${GITHUB}`)
    expect(browsed(ran())).toEqual([openUrlArgv(GITHUB)])
  })

  test('failures end a headless run with a non-zero exit code', async ($, on) => {
    const use = stubHost(on)
    use({})
    expect((await run($, 'bogus')).exitCode).toBe(1)
    expect((await run($, GITHUB)).exitCode).toBeUndefined()
  })

  test('anything else is refused before a command runs', async ($, on) => {
    const use = stubHost(on)
    for (const target of [
      'https://github.com/Kikobeats/dotfiles',
      '/Applications/Calculator.app',
      '-a',
      '27abc',
      'file:///etc/passwd',
      '$(open',
      'http://github.com/a/b/pull/1'
    ]) {
      const ran = use({})
      expect(await openPr($, target)).toBe(`${target} is not a pull request url or number`)
      expect(ran()).toEqual([])
    }
    const ran = use({})
    expect(await openPr($, `${GITHUB} 27`)).toBe('pass one pull request, a url or a number')
    expect(ran()).toEqual([])
  })

  test('every failure says why, opens nothing, and never prints origin credentials', async ($, on) => {
    const use = stubHost(on)
    const cases: [Host, string][] = [
      [{ origin: null, upstream: GITHUB_ORIGIN }, 'not in a git checkout with an origin remote: no remote named origin'],
      [{}, 'not in a git checkout with an origin remote: fatal: not a git repository (or any of the parent directories): .git'],
      [{ origin: 'https://user:s3cr3t@bitbucket.org/a/b.git' }, 'origin is not on github.com or gitlab.com'],
      [{ origin: GITHUB_ORIGIN, forge: () => ({ stdout: JSON.stringify({ url: '/Applications/Calculator.app' }) }) }, 'github gave no pull request url'],
      [{ origin: GITHUB_ORIGIN, forge: () => ({ stdout: 'not json' }) }, 'github gave no pull request url'],
      [{ origin: GITHUB_ORIGIN, missing: ['gh'] }, 'cannot read the pull request: spawn gh ENOENT'],
      [
        { origin: GITHUB_ORIGIN, forge: () => ({ exitCode: 1, stderr: 'no pull requests found for branch "master"\n' }) },
        'cannot read the pull request: no pull requests found for branch "master"'
      ]
    ]
    for (const [host, message] of cases) {
      const ran = use(host)
      expect(await openPr($)).toBe(message)
      expect(browsed(ran())).toEqual([])
    }
    const ran = use({ browser: { exitCode: 1, stderr: 'no browser\n' } })
    expect(await openPr($, GITHUB)).toBe(`cannot open ${GITHUB}: no browser`)
    expect(browsed(ran())).toEqual([openUrlArgv(GITHUB)])
  })
})

describe('/open-pr falls back to the pull request recorded when it was created', () => {
  const badCredentials = { exitCode: 1, stderr: 'HTTP 401: Bad credentials' }
  const why = 'cannot read the pull request: HTTP 401: Bad credentials'
  const fallback = (url: string, reason = why) => `Opened ${url} (recorded when it was created; ${reason})`
  const offline = { origin: GITHUB_ORIGIN, forge: () => badCredentials }

  const createOn = async ($: Engine, use: (host: Host) => unknown, host: Host, command: string, stdout: string) => {
    use({ ...host, bash: { stdout } })
    await bash($, command)
  }

  test('gh pr create on this branch is recorded, and opened when gh cannot answer', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'git push -u origin HEAD && gh pr create --fill', `${GITHUB}\n`)
    const ran = use(offline)
    expect(await openPr($)).toBe(fallback(GITHUB))
    expect(browsed(ran())).toEqual([openUrlArgv(GITHUB)])
  })

  test('each branch keeps its own pull request, and a newer one replaces it', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, { ...offline, branch: 'feat-a' }, 'gh pr create --fill', 'https://github.com/kikobeats/dotfiles/pull/1')
    await createOn($, use, { ...offline, branch: 'feat-b' }, 'gh pr create --fill', 'https://github.com/kikobeats/dotfiles/pull/2')
    await createOn($, use, { ...offline, branch: 'feat-a' }, 'gh pr create --fill', 'https://github.com/kikobeats/dotfiles/pull/3')
    use({ ...offline, branch: 'feat-b' })
    expect(await openPr($)).toBe(fallback('https://github.com/kikobeats/dotfiles/pull/2'))
    use({ ...offline, branch: 'feat-a' })
    expect(await openPr($)).toBe(fallback('https://github.com/kikobeats/dotfiles/pull/3'))
    const ran = use({ ...offline, branch: 'feat-c' })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('--head names the branch, and glab mr create counts too, drafts included', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, { ...offline, branch: 'master' }, 'gh pr create --head Kikobeats:fix-login --fill', GITHUB)
    use(offline)
    expect(await openPr($)).toBe(fallback(GITHUB))
    const gitlab = { origin: GITLAB_ORIGIN, forge: () => badCredentials }
    await createOn($, use, gitlab, 'glab mr create --draft --fill --yes', `Creating draft merge request for fix-login into master in microlink/api\n\n${GITLAB}\n`)
    use(gitlab)
    expect(await openPr($)).toBe(fallback(GITLAB))
  })

  test('nothing is recorded for a create that runs elsewhere, fails, or prints no single pull request', async ($, on) => {
    const use = stubHost(on)
    for (const command of [
      'cd ../other && gh pr create --fill',
      'gh pr create -R acme/app --fill',
      'GH_REPO=acme/app gh pr create',
      'git -C ../other push && gh pr create',
      "grep -rn 'gh pr create' ."
    ]) {
      await createOn($, use, offline, command, GITHUB)
    }
    use({ ...offline, bash: { exitCode: 1, stdout: GITHUB } })
    await bash($, 'gh pr create --fill')
    await createOn($, use, offline, 'gh pr create --fill', `${GITHUB}\nhttps://github.com/kikobeats/dotfiles/pull/50`)
    await createOn($, use, offline, 'gh pr create --fill', OTHER_REPO)
    await createOn($, use, offline, 'gh pr create --fill', 'https://github.com.evil.io/kikobeats/dotfiles/pull/27')
    const ran = use(offline)
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('a pull request body or another command in the line never hides or renames the create', async ($, on) => {
    const use = stubHost(on)
    const body = "--body \"$(cat <<'EOF'\n## Test\ncd skills && node --test\nuse git -C dir, --repo x, -s y\nEOF\n)\""
    const cases: [string, string][] = [
      [`git push -u origin HEAD && gh pr create --title "feat: x" ${body}`, 'branch-1'],
      ["gh pr create --title x --body-file - <<'EOF'\ncd skills && node --test\nEOF", 'branch-2'],
      ['git commit -s -m "add -s flag" && git push && gh pr create --fill', 'branch-3'],
      ['GH_PROMPT_DISABLED=1 gh pr create --fill', 'branch-4'],
      ['command gh pr create --fill --head Kikobeats:branch-5', 'branch-5']
    ]
    for (const [index, [command, branch]] of cases.entries()) {
      const url = `https://github.com/kikobeats/dotfiles/pull/${100 + index}`
      await createOn($, use, { ...offline, branch: branch === 'branch-5' ? 'master' : branch }, command, url)
      use({ ...offline, branch })
      expect(await openPr($)).toBe(fallback(url))
    }
  })

  test('a branch name reused after its pull request merged never opens the old one', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    const ran = use({ ...offline, reflog: [`${'b'.repeat(40)} branch: Created from HEAD`] })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('the record holds the branch tip after the create, not the commit it branched from', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'git commit -m x && git push -u origin HEAD && gh pr create --fill', GITHUB)
    const ran = use({ ...offline, reflog: [`${BRANCHED_FROM} branch: Created from HEAD`] })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('a create inside a branch round trip records nothing, since the branch it ran on is unknown', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, { ...offline, branch: 'feat' }, 'git checkout -b fix/x && git commit -am x && git push -u origin HEAD && gh pr create --fill && git checkout -', GITHUB)
    await createOn($, use, { ...offline, branch: 'feat' }, 'git switch -c fix/y && gh pr create --fill; git switch -', GITHUB)
    const ran = use({ ...offline, branch: 'feat' })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test("a subagent's create is not recorded and drops the repo's records, since its folder and branch are unknown", async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    use({ ...offline, bash: { stdout: 'https://github.com/kikobeats/dotfiles/pull/30' } })
    await bash($, 'gh pr create --fill', 'agent-1')
    const ran = use(offline)
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('a rebase after creation keeps the record, since the reflog still holds the commit', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    use({
      ...offline,
      reflog: [
        `${'c'.repeat(40)} rebase (finish): refs/heads/fix-login onto ${'d'.repeat(40)}`,
        `${'b'.repeat(40)} commit (amend): work`,
        `${CREATED_AT} commit: work`
      ]
    })
    expect(await openPr($)).toBe(fallback(GITHUB))
  })

  test('a branch reset away from the recorded tip and moved back to it never opens the old record', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    const ran = use({
      ...offline,
      reflog: [
        `${CREATED_AT} merge origin/fix-login: Fast-forward`,
        `${BRANCHED_FROM} reset: moving to HEAD~1`,
        `${CREATED_AT} commit: work`
      ]
    })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('a recorded entry that git expired since never opens, even when the tip came back', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    const ran = use({
      ...offline,
      reflog: [`${CREATED_AT}@1002 merge origin/fix-login: Fast-forward`, `${BRANCHED_FROM}@1001 reset: moving to HEAD~1`]
    })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('a pull request created on a branch whose tip entry is its creation opens', async ($, on) => {
    const use = stubHost(on)
    const created = { ...offline, reflog: [`${CREATED_AT} branch: Created from origin/feat`] }
    await createOn($, use, created, 'gh pr create --fill', GITHUB)
    use({ ...created, reflog: [`${'c'.repeat(40)} commit: more`, `${CREATED_AT} branch: Created from origin/feat`] })
    expect(await openPr($)).toBe(fallback(GITHUB))
  })

  test('a command that only mentions a create in quoted text leaves the records alone', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    await createOn($, use, offline, 'git commit -m "create the pr" && gh pr view --json url', GITHUB)
    use({ ...offline, bash: { stdout: GITHUB } })
    await bash($, 'echo "gh pr new" && gh pr view', 'agent-1')
    use(offline)
    expect(await openPr($)).toBe(fallback(GITHUB))
  })

  test('a branch reset or forced to another start after creation never opens the old record', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    for (const reset of ['branch: Reset to main', 'reset: moving to origin/main', 'branch: Created from main']) {
      for (const reflog of [
        [`${'e'.repeat(40)} ${reset}`, `${CREATED_AT} commit: work`],
        [`${'e'.repeat(40)}@2001 commit: new work`, `${CREATED_AT}@2000 ${reset}`]
      ]) {
        const ran = use({ ...offline, reflog })
        expect(await openPr($)).toBe(why)
        expect(browsed(ran())).toEqual([])
      }
    }
  })

  test('a head that is not a plain branch name makes the create unreadable', () => {
    for (const command of ['gh pr create --head "$BRANCH" --fill', 'gh pr create --head $BRANCH', "glab mr create -s 'a b' --fill"]) {
      expect(createCallOf(command)).toBe(null)
    }
    expect(createCallOf('glab mr create -s "feat-x" --fill')).toEqual({ head: 'feat-x' })
    expect(createCallOf('gh pr create --head a --fill --head b')).toEqual({ head: 'b' })
    expect(createCallOf('gh pr create -dH feat')).toEqual({ head: 'feat' })
    expect(createCallOf('gh pr new --fill --head feat')).toEqual({ head: 'feat' })
    expect(createCallOf('gh pr create --fill -Hfeat')).toBe(null)
    expect(createCallOf('glab mr create --fill -sfeat')).toBe(null)
    expect(createCallOf('gh pr create --fill --head feat\ngh pr create --fill --head other')).toBe(null)
    expect(createCallOf('glab mr create --fill -s a; glab mr create --fill -s b')).toBe(null)
    expect(createCallOf('gh pr create --body-file <(echo x) --head feat --fill')).toBe(null)
    expect(createCallOf('GIT_DIR=../x/.git gh pr create --fill')).toBe(null)
    expect(createCallOf('git commit -C HEAD --amend && gh pr create --fill')).toEqual({ head: null })
    expect(createCallOf('git -C ../other push && gh pr create --fill')).toBe(null)
    expect(createCallOf('git --git-dir ../x/.git push && gh pr create --fill')).toBe(null)
    expect(createCallOf('git --no-pager checkout x && gh pr create --fill && git --no-pager checkout -')).toBe(null)
    expect(createCallOf('git -C . -c core.pager=cat switch x && gh pr create --fill')).toBe(null)
  })

  test('a record whose pull request merged into a default branch never opens, even after a fast-forward reuse', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    const reused = [`${'f'.repeat(40)} commit: task 2`, `${'e'.repeat(40)} merge origin/master: Fast-forward`, `${CREATED_AT} commit: work`]
    let ran = use({ ...offline, reflog: reused, mergedInto: 'refs/remotes/origin/master' })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
    ran = use({ ...offline, reflog: reused, mergedInto: 'refs/remotes/origin/feat' })
    expect(await openPr($)).toBe(fallback(GITHUB))
  })

  test('a branch that took in newer default-branch commits after a squash merge never opens the old record', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    const pulled = [`${'f'.repeat(40)} commit: more`, `${'e'.repeat(40)} pull origin master: Merge made by the 'ort' strategy.`, `${CREATED_AT} commit: work`]
    let ran = use({ ...offline, reflog: pulled, baseWithDefault: 'e'.repeat(40) })
    expect(await openPr($)).toBe(why)
    ran = use({ ...offline, cannotListRemotes: true })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('a create the watcher cannot attribute drops the records of the branches it touched', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    await createOn($, use, offline, 'git checkout fix-login && git push && gh pr create --fill', 'https://github.com/kikobeats/dotfiles/pull/28')
    const ran = use(offline)
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('a quoted or continued --head is read, and one that cannot be read records nothing', async ($, on) => {
    const use = stubHost(on)
    const named: [string, string][] = [
      ['gh pr create --head "feat-q" --fill', 'feat-q'],
      ["gh pr create \\\n  --head 'Kikobeats:feat-c' \\\n  --fill", 'feat-c']
    ]
    for (const [command, branch] of named) {
      await createOn($, use, { ...offline, branch: 'master' }, command, GITHUB)
      use({ ...offline, branch })
      expect(await openPr($)).toBe(fallback(GITHUB))
      use({ ...offline, branch: 'master' })
      expect(await openPr($)).toBe(why)
    }
    for (const command of ['gh pr create --head "$BRANCH" --fill', 'gh pr create --head "two words" --fill']) {
      await createOn($, use, { ...offline, branch: 'master' }, command, GITHUB)
      const ran = use({ ...offline, branch: 'master' })
      expect(await openPr($)).toBe(why)
      expect(browsed(ran())).toEqual([])
    }
  })

  test('a command that switches branch after the create records nothing, unless --head named it', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, { ...offline, branch: 'feat', branchAfterCommand: 'master' }, 'git push -u origin feat && gh pr create --fill && git checkout master', GITHUB)
    let ran = use({ ...offline, branch: 'master' })
    expect(await openPr($)).toBe(why)
    ran = use({ ...offline, branch: 'feat' })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
    await createOn($, use, { ...offline, branch: 'feat', branchAfterCommand: 'master' }, 'gh pr create --fill --head feat && git checkout master', GITHUB)
    use({ ...offline, branch: 'feat' })
    expect(await openPr($)).toBe(fallback(GITHUB))
  })

  test('glab -H names a repository, never a branch', async ($, on) => {
    const use = stubHost(on)
    const gitlab = { origin: GITLAB_ORIGIN, forge: () => badCredentials }
    await createOn($, use, gitlab, 'glab mr create -H Kikobeats/api --fill --yes', GITLAB)
    use(gitlab)
    expect(await openPr($)).toBe(fallback(GITLAB))
  })

  test('a command too long to read is not watched', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, `gh pr create --fill --body "${'x'.repeat(70_000)}"`, GITHUB)
    use(offline)
    expect(await openPr($)).toBe(why)
  })

  test('a recorded pull request opens only from a checkout of its repo', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    const ran = use({ origin: 'git@github.com:acme/app.git', forge: () => badCredentials })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('a fork records its upstream pull request, and an ssh host alias matches github.com', async ($, on) => {
    const use = stubHost(on)
    const fork = { origin: 'git@github.com:Kikobeats/mql.git', upstream: 'https://github.com/microlinkhq/mql.git', forge: () => badCredentials }
    const upstreamPr = 'https://github.com/microlinkhq/mql/pull/12'
    await createOn($, use, fork, 'gh pr create --fill', upstreamPr)
    use(fork)
    expect(await openPr($)).toBe(fallback(upstreamPr))
    const alias = { origin: 'git@github-work:Kikobeats/dotfiles.git' }
    await createOn($, use, alias, 'gh pr create --fill', GITHUB)
    use(alias)
    expect(await openPr($)).toBe(fallback(GITHUB, 'origin is not on github.com or gitlab.com'))
  })

  test('a forge that answered is believed, a number never falls back, and a detached HEAD matches nothing', async ($, on) => {
    const use = stubHost(on)
    await createOn($, use, offline, 'gh pr create --fill', GITHUB)
    let ran = use({ origin: GITHUB_ORIGIN, forge: () => ({ exitCode: 1, stderr: 'warning: update gh\nno pull requests found for branch "fix-login"' }) })
    expect(await openPr($)).toBe('cannot read the pull request: no pull requests found for branch "fix-login"')
    ran = use(offline)
    expect(await openPr($, '27')).toBe(why)
    ran = use({ ...offline, branch: '' })
    expect(await openPr($)).toBe(why)
    expect(browsed(ran())).toEqual([])
  })

  test('the watcher never changes what the command returns', async ($, on) => {
    const use = stubHost(on)
    use({ ...offline, bash: { stdout: GITHUB } })
    const ran = await bash($, 'gh pr create --fill')
    expect(ran.deny).toBeUndefined()
    expect((ran.result as { stdout: string }).stdout).toBe(GITHUB)
  })
})
