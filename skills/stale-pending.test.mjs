import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HOOKS_DIR } from './hooks.mjs'

const HOOK = join(HOOKS_DIR, 'stale-pending.mjs')
const SESSION = '11111111-2222-3333-4444-555555555555'
const PR = 'https://github.com/o/r/pull/7'
const MINUTE_MS = 60_000
const ago = minutes => new Date(Date.now() - minutes * MINUTE_MS).toISOString()

const prompt = (content = 'fix it', extra = {}) => ({ type: 'user', entrypoint: 'cli', timestamp: ago(60), message: { content }, ...extra })
const call = (command, { id = 'toolu_1', minutes = 10 } = {}) => ({
  type: 'assistant',
  entrypoint: 'cli',
  timestamp: ago(minutes),
  message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }
})
const result = (id = 'toolu_1', isError = false, minutes = 10) => ({
  type: 'user',
  entrypoint: 'cli',
  timestamp: ago(minutes),
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'out', is_error: isError }] }
})
const ran = (command, options = {}) => [call(command, options), result(options.id, false, options.minutes)]
const feedback = reason => ({ type: 'user', isMeta: true, timestamp: ago(5), message: { content: `Stop hook feedback:\n${reason}` } })

const utimesAgo = (path, minutes) => {
  const at = new Date(Date.now() - minutes * MINUTE_MS)
  utimesSync(path, at, at)
}

const writeSubagent = (dir, { name = 'agent-1.jsonl', entries, minutesAgo }) => {
  const path = join(dir, SESSION, 'subagents', name)
  mkdirSync(entries ? join(path, '..') : path, { recursive: true })
  if (entries) writeFileSync(path, entries.map(entry => JSON.stringify(entry)).join('\n'))
  if (minutesAgo !== undefined) utimesAgo(path, minutesAgo)
}

const session = ({ entries = ran('gh pr create --fill'), writtenMinutesAgo, subagentEntries, subagentName, subagentMinutesAgo, subagentLink, subagents = [], report, input = {}, transcript, brokenList } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'stale-pending-'))
  const path = join(dir, `${SESSION}.jsonl`)
  const outputFile = join(dir, 'task.output')
  if (report !== undefined) writeFileSync(outputFile, report)
  const all = [prompt(), ...entries]
  writeFileSync(path, transcript ?? `${all.map(entry => JSON.stringify(entry)).join('\n').replaceAll('OUTPUT_FILE', outputFile)}\n`)
  if (subagentEntries !== undefined) writeSubagent(dir, { name: subagentName, entries: subagentEntries, minutesAgo: subagentMinutesAgo })
  for (const subagent of subagents) writeSubagent(dir, subagent)
  if (subagentLink) {
    mkdirSync(join(dir, SESSION, 'subagents'), { recursive: true })
    symlinkSync(join(dir, 'nowhere'), join(dir, SESSION, 'subagents', subagentName))
  }
  if (brokenList) writeFileSync(join(dir, 'pending'), '')
  if (writtenMinutesAgo !== undefined) {
    mkdirSync(join(dir, 'pending'))
    const pending = join(dir, 'pending', `${SESSION}.md`)
    writeFileSync(pending, '# chat\n')
    utimesAgo(pending, writtenMinutesAgo)
  }
  const { status, stdout, stderr } = spawnSync(process.execPath, [HOOK], {
    encoding: 'utf8',
    env: { CLAUDE_CONFIG_DIR: dir },
    input: typeof input === 'string' ? input : JSON.stringify({ session_id: SESSION, transcript_path: path, stop_hook_active: false, ...input })
  })
  assert.equal(status, 0, stderr)
  return stdout ? JSON.parse(stdout) : null
}

test('a change after the list was written blocks, naming the file and the change', () => {
  const { decision, reason } = session({ writtenMinutesAgo: 30 })
  assert.equal(decision, 'block')
  assert.match(reason, new RegExp(`${SESSION}\\.md is older than`))
  assert.match(reason, /rewrite it now.*\[pending-stale toolu_1\]$/)
})

test('a missing list is stale only when there is a change', () => {
  assert.match(session().reason, /does not exist/)
  assert.equal(session({ entries: ran('gh pr view 7') }), null)
  assert.equal(session({ entries: [] }), null)
})

test('a list written after the change is fresh', () => {
  assert.equal(session({ writtenMinutesAgo: 1 }), null)
})

test('a list written while the changing command was still running is fresh', () => {
  const entries = [call('gh pr merge 7', { minutes: 10 }), result('toolu_1', false, 2)]
  assert.equal(session({ entries, writtenMinutesAgo: 5 }), null)
})

const CHANGES = [
  'git push && gh pr create --fill',
  'git push\ngh pr create --fill',
  'cd /x\n\tglab mr merge 5',
  'gh -R o/r pr merge 7 --squash',
  'gh pr \\\n  close 7',
  'gh pr reopen 7',
  'cd /x; gh issue create -t a -b b',
  'gh issue close 3',
  'gh issue reopen 3',
  'glab mr create --fill --yes',
  'glab mr merge 5 -R g/n --squash',
  'glab mr accept 5',
  'glab issue close 3',
  'GH_TOKEN=x gh pr merge 7',
  'url=$(gh pr create --fill)',
  'url="$(gh pr create --fill)"',
  "gh pr create --body \"$(cat <<'EOF'\nit's done; \"quoted\nEOF\n)\"",
  'if true; then gh pr merge 7; fi',
  'gh api repos/o/r/pulls -X POST -f title=a',
  'gh api repos/o/r/issues -f title=a',
  'gh api -X PUT repos/o/r/pulls/7/merge',
  'gh api repos/o/r/issues/3 --method=PATCH -f state=closed',
  "gh api 'repos/o/r/pulls/7' -XPATCH -f state=closed",
  'glab api -X PUT projects/1/merge_requests/5/merge',
  'glab api -X PUT projects/1/merge_requests/5 -f state_event=close',
  'glab api projects/g%2Fn/issues -f title=a',
  'gh pr revert 7',
  "# it's done\ngh pr merge 7 -b 'x'",
  'url="`gh pr create --fill`"',
  'x="$(gh pr create --title "a b" --body "$(cat f)")"',
  'x="$( (gh pr create) 2>&1 )"',
  'timeout 60 gh pr merge 7',
  'sudo -u me gh pr close 7',
  'echo 7 | xargs -I {} gh pr close {}',
  'env GH_TOKEN=x gh pr merge 7',
  '/opt/homebrew/bin/gh pr merge 7',
  'gh api -X PUT repos/o/r/pulls/$pr/merge',
  'gh api repos/o/r/issues/${N} -X PATCH -f state=closed',
  'gh api -X=PUT repos/o/r/pulls/7/merge',
  'glab api -X PUT "projects/1/merge_requests/5?state_event=close"',
  'cat <<<EOF\ngh pr merge 7\nEOF',
  'gh --repo o/r pr merge 7',
  'gh pr new -f',
  'gh issue new -t a',
  'glab mr new',
  'glab mr for 3',
  'glab mr close 5',
  'glab mr reopen 5',
  'glab issue new',
  '! gh pr merge 7',
  '{ gh pr merge 7; }',
  'command gh pr merge 7',
  'for n in 1; do gh pr close $n; done',
  'if a; then b; elif gh pr merge 7; then c; fi',
  'if a; then b; else gh pr merge 7; fi',
  'exec gh pr merge 7',
  'if gh pr merge 7; then b; fi',
  'nohup gh pr merge 7 &',
  'until gh pr merge 7; do sleep 1; done',
  'while gh pr close 7; do break; done',
  'time -p gh pr merge 7',
  'gtimeout 5 gh pr merge 7',
  'nice -n 5 gh pr merge 7',
  'stdbuf -oL gh pr merge 7',
  'gh api -X put repos/o/r/pulls/7/merge',
  'gh api --method PUT repos/o/r/pulls/7/merge',
  'gh api repos/o/r/pulls -F title=a',
  'gh api repos/o/r/pulls --field title=a',
  'gh api repos/o/r/pulls --raw-field title=a',
  'gh api repos/o/r/pulls --input body.json',
  'gh api repos/o/r/pulls -ftitle=a',
  'glab api projects/1/merge_requests --form title=a',
  "gh api 'repos/o/r/issues?x=1' -f title=a",
  'gh api -X PATCH repos/o/r/issues/3 -fstate=closed',
  'gh api -X PATCH repos/o/r/issues/3 -Fstate=closed',
  'gh api -X PATCH repos/o/r/issues/3 --field=state=closed',
  'gh api -X PATCH repos/o/r/issues/3 --raw-field=state=closed',
  "gh api -X PATCH repos/o/r/issues/3 -f 'state=closed'",
  'glab api -X PUT "projects/1/merge_requests/5?a=1&state_event=close"',
  'cat <<EOF && gh pr merge 7\nx\nEOF',
  'echo $#; gh pr merge 7',
  '\\gh pr merge 7',
  '"gh" pr merge 7',
  'env; gh pr merge 7',
  'sudo -nu me gh pr merge 7',
  'sudo --ex-t gh pr merge 7',
  'xargs -e gh pr close 7',
  'xargs --edit gh pr close 7',
  'sudo -ugreg gh pr merge 7',
  'sudo -hhost gh pr merge 7',
  'sudo -cclass gh pr merge 7',
  'sudo -aauth gh pr merge 7',
  'sudo -h host gh pr merge 7',
  'sudo -c class gh pr merge 7',
  'sudo -a auth gh pr merge 7',
  'env -iS \'gh pr close 7\'',
  "env -v -S 'gh pr close 7'",
  "env -ivS 'gh pr close 7'",
  'sudo -S gh pr merge 7',
  'sudo -Sn gh pr merge 7',
  "env -S 'FOO=1 gh pr close 7'",
  "env -S '-i gh pr close 7'",
  "env -S '-- gh pr close 7'",
  'sudo -nugreg gh pr merge 7',
  'nice -n +5 gh pr close 7',
  'timeout --kill-after .5 60 gh pr close 7',
  'timeout 1.5m gh pr close 7',
  'timeout 1e2 gh pr close 7',
  "env -S '# note' gh pr close 7",
  "env -S 'A=x#y gh pr close 7'",
  "env -S '-C \"#dir\" gh pr close 7'",
  "env -S \"-C '#dir' gh pr close 7\"",
  'url="$(\'x\'; function f { case a in a) gh pr create;; esac; }; f)"',
  "env -S 'gh pr close 7 # note'",
  "env -S 'A=1 # note' gh pr close 7",
  "env -S '\"gh\" pr merge 7'",
  "env -S \"'gh' pr merge 7\"",
  'url="$(function f { case a in a) gh pr create --fill;; esac; }; f)"',
  'function f { case a in a) gh pr create;; esac; }',
  'url="$(function { case a in a) gh pr create;; esac; }; f)"',
  'url="$(function f g { case a in a) gh pr create;; esac; }; f)"',
  String.raw`env -S 'A=\" gh pr close 7'`,
  String.raw`env -S 'A=\' gh pr close 7'`,
  String.raw`env -S 'A="x\"y z" gh pr close 7'`,
  String.raw`env -S 'A=x\ y gh pr close 7'`,
  'timeout 1E+2s gh pr close 7',
  'timeout --kill-after 1e-1 5 gh pr close 7',
  "env -S 'NOTE=\"two words\"' gh pr close 7",
  "env -S 'NOTE=\"two words\" gh pr close 7'",
  "env -S \"NOTE='two words' gh pr close 7\"",
  'env -S gh pr close 7',
  "env -S 'gh pr close 7'",
  "env -S'gh pr close 7'",
  'env --split-string=gh pr close 7',
  'env --split-string gh pr close 7',
  "env -i -S 'timeout 5 gh pr close 7'",
  'xargs -S 255 gh pr close 7',
  "env --split-string 'timeout 5 gh pr close 7'",
  "env -S 'gh\tpr close 7'",
  'x="$(time -p case a in b) gh pr create;; esac)"',
  'timeout -k5s -s KILL gh pr merge 7',
  'gtimeout -k5s --signal KILL gh pr merge 7',
  'sudo -nuroot gh pr merge 7',
  'sudo -uroot gh pr merge 7',
  'xargs -tI {} gh pr close {}',
  'xargs -pr gh pr close 7',
  'env -P /bin -a name --argv0 name FOO=/x/gh gh pr merge 7',
  'sudo -C 3 -T 5 -D /x --chdir /x -g g --group g -p p --prompt p -R /r --chroot /r -r r --role r -t t --type t -U u --other-user u --user u --host h gh pr merge 7',
  'time -f %e --format %e -o f --output f gh pr merge 7',
  'xargs -E end -I {} -J {} --arg-file f --delimiter , --process-slot-var v gh pr close {}',
  'stdbuf --input L gh pr merge 7',
  'gtimeout --signal KILL gh pr merge 7',
  'x="$(time case a in b) gh pr create;; esac)"',
  'x="$(f() { case a in b) true;; esac; }; gh pr create)"',
  'x="`case a in b) true`"; gh pr create --title "t"',
  'x="$(echo; esac)"; gh pr create --title "t"',
  'gh api -X PUT "repos/o/r/pulls/$(cat n)/merge"',
  'gh api -X PUT repos/o/r/pulls/`cat n`/merge',
  'gh api -X PUT repos/o/r/pulls/$(cat n)/merge',
  'echo $(gh pr create)',
  'x="$(if a; then case b in c) gh pr create;; esac; fi)"',
  'x="$(echo case)"; gh pr create --title "t"',
  'sudo -p prompt gh pr merge 7',
  'xargs -J {} gh pr close {}',
  'stdbuf --input L --output L --error L gh pr merge 7',
  'sudo -E gh pr merge 7',
  'x="$(case a in b) gh pr create;; esac)"',
  'x="$(case a in b) (cd d); gh pr create;; esac)"',
  'if a; then case b in c) x="$(gh pr create)";; esac; fi',
  'x="`case a in b) true;; esac`"; gh pr create --title "t"',
  'x="$(cd "a" && gh pr create)"',
  'x="$(cd "$d" && gh pr create --title "t (1)")"',
  'x="`cd "a" && gh pr create`"',
  'x="$((1+2))$(gh pr create)"',
  'x="$( (cd a); gh pr create)"',
  'timeout -s KILL 60 gh pr merge 7',
  'timeout -k 5 1.5m gh pr merge 7',
  'timeout --signal KILL --kill-after 5 60 gh pr merge 7',
  'gtimeout -s 9 5 gh pr merge 7',
  'env -u A -C /x gh pr merge 7',
  'env --unset A --chdir /x gh pr merge 7',
  'nice --adjustment 5 gh pr merge 7',
  'stdbuf -i L -o L -e L gh pr merge 7',
  'sudo -g wheel --user me --group wheel gh pr merge 7',
  'time -o t.log -f %e gh pr merge 7',
  'nohup timeout 5 env A=1 gh pr merge 7',
  'echo 7 | xargs -n 1 -P 2 -L 1 -d , -E end -s 100 -a f gh pr close',
  'gh api -H x repos/o/r/pulls -f title=a',
  'gh api --header x repos/o/r/pulls -f title=a',
  'gh api --hostname x repos/o/r/pulls -f title=a',
  'gh api -q x repos/o/r/pulls -f title=a',
  'gh api --jq x repos/o/r/pulls -f title=a',
  'gh api -t x repos/o/r/pulls -f title=a',
  'gh api --template x repos/o/r/pulls -f title=a',
  'gh api -p x repos/o/r/pulls -f title=a',
  'gh api --preview x repos/o/r/pulls -f title=a',
  'gh api --cache x repos/o/r/pulls -f title=a',
  'gh api --output x repos/o/r/pulls -f title=a',
  'gh api -X POST -f title=a -F body=b --field c=d --raw-field e=f repos/o/r/pulls',
  'glab api --form a=b --input f --method POST projects/1/issues'
]

for (const command of CHANGES) {
  test(`counts as a change: ${command}`, () => {
    assert.equal(session({ entries: ran(command) })?.decision, 'block')
  })
}

const READS = [
  'gh pr view 7',
  'gh pr list --state merged',
  'gh pr checks 7 --watch',
  'gh pr comment 7 -b "please merge"',
  'gh pr create --help',
  'echo "gh pr create"',
  "grep -r 'gh pr merge' .",
  'rg "x; gh issue close 3" notes',
  "cat > a.md <<'EOF'\ngh pr create\nEOF",
  'gh api repos/o/r/pulls',
  'gh api repos/o/r/pulls/7 --jq .state',
  'gh api -X GET repos/o/r/issues -f state=all',
  'gh api repos/o/r/issues/3/comments -f body=hi',
  'gh api -X PATCH repos/o/r/pulls/7 -F body=@body.md',
  'glab api -X PUT projects/1/merge_requests/5 --input body.json',
  'gh api repos/o/r/pulls/7/comments/9/replies -f body=hi',
  'git merge origin/master',
  'gh pr create -h',
  'gh pr create --dry-run',
  'gh pr create --web',
  'gh issue create -w',
  'gh pr merge 7 --disable-auto',
  'ls # then; gh pr merge 7',
  'echo "$(date); gh pr create"',
  'echo "\\`gh pr create\\`"',
  'cat <<\\EOF\ngh pr create\nEOF',
  "cat <<'END-OF'\ngh pr create\nEND-OF",
  'xargs grep -l pattern',
  'sudo -Eu me echo gh pr merge 7',
  'sudo --edit gh pr merge 7',
  'sudo -e gh pr merge 7',
  'sudo -Ne gh pr merge 7',
  'sudo -Le gh pr merge 7',
  'sudo -ne gh pr merge 7',
  'echo "$(echo env case); gh pr create"',
  'echo "$(echo function { case); gh pr create"',
  'echo "$(function f case a in b) true;; esac); gh pr create"',
  'echo "$(function f case a in b) gh pr create"',
  'echo "$(\'function\' f { case); gh pr create"',
  'echo "$("function" f { case); gh pr create"',
  'echo "$(\\function f { case); gh pr create"',
  'echo "$(function f { echo { case a in b) gh pr create"',
  'echo "$(echo if -n case); gh pr create"',
  'echo "$(echo ! case); gh pr create"',
  'echo "$(echo time case); gh pr create"',
  'echo "$(env case a in b) true;; esac); gh pr create"',
  'echo "$(A=1 case a in b) true;; esac); gh pr create"',
  'echo "$(timeout 5 case a in b) true;; esac); gh pr create"',
  "env -S 'echo gh pr close 7'",
  'env -S',
  'env -i printf gh pr close 2',
  'env FOO=/x/gh printf gh pr close 2',
  'gh api -X PATCH "repos/o/r/issues/$(cat n)" -f title=u',
  'gh api -X PATCH repos/o/r/issues/$(cat n) -f title=u',
  'gh api -X PATCH repos/o/r/issues/`cat n` -f title=u',
  'gh --version; hub pr merge 7',
  'gh --version; sudo hub pr merge 7',
  'echo "$(case a in b) true;; esac); gh pr create"',
  'echo "$( (date) ); gh pr create"',
  'gh api -X PATCH repos/o/r/issues/3 -f title=a # not ?state=closed',
  'timeout 60 echo gh pr merge 7',
  'sudo -u me echo gh pr merge 7',
  'xargs -I {} echo gh pr close {}',
  'env grep gh pr merge f',
  'timeout 60',
  'gh api repos/o/r/issues/3/comments -f body=see/pulls',
  'gh api -X POST repos/o/r/forks -H X-Ref:/issues',
  'git commit -m "use $(echo x) then; gh pr merge 7"',
  'cat <<-EOF\n\tgh pr create\n\tEOF',
  'cat <<EOF\na\nEOFs\ngh pr create\nEOF',
  'gh api -X POST repos/o/r/forks # not repos/o/r/pulls',
  "echo '$(gh pr create)'",
  'echo "\\$(gh pr create)"',
  'timeout 60 gh pr view 7'
]

for (const command of READS) {
  test(`is not a change: ${command}`, () => {
    assert.equal(session({ entries: ran(command) }), null)
  })
}

test('a failed or rejected call is not a change', () => {
  assert.equal(session({ entries: [call('gh pr merge 7'), result('toolu_1', true)] }), null)
})

const notification = (summary, extra = '') =>
  `<task-notification>\n<task-id>btask1</task-id>\n<output-file>OUTPUT_FILE</output-file>\n<status>completed</status>\n<summary>${summary}</summary>\n${extra}</task-notification>`
const watchDone = notification('Background command "Watch the PR" completed (exit code 0)')
const delivered = content => [{ type: 'user', entrypoint: 'cli', origin: { kind: 'task-notification' }, timestamp: ago(10), message: { content } }]

test('a background watch that reports merged or closed is a change', () => {
  const reports = [`${PR} MERGED\n`, `${PR} CLOSED\n`, 'r#7 merged\n', 'g/n!5 merged\n', 'https://gitlab.com/g/n/-/merge_requests/5 merged\n']
  for (const report of [...reports, 'https://github.com/o/r/issues/3 closed\n', `${'.\n'.repeat(20_000)}${PR} MERGED\n`]) {
    assert.match(session({ entries: delivered(watchDone), report }).reason, /\[pending-stale btask1-[0-9a-f]{12}\]/, report)
  }
})

test('a watch notification delivered in the middle of a turn counts too', () => {
  const entries = [{ type: 'attachment', timestamp: ago(10), attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: watchDone } }]
  assert.ok(session({ entries, report: `${PR} MERGED\n` }))
})

test('a monitor event that reports a merge is a change', () => {
  const content = notification('Monitor "watch" stream ended', `<event>${PR} MERGED</event>\n`)
  assert.ok(session({ entries: delivered(content) }))
})

const monitorEvent = (line, minutes) => delivered(notification('Monitor event: "watch"', `<event>${line}</event>\n`)).map(entry => ({ ...entry, timestamp: ago(minutes) }))

test('a watch that repeats its report is one change, and another report from it is a new one', () => {
  const first = session({ entries: monitorEvent(`${PR} MERGED`, 10) })
  const repeated = [...monitorEvent(`${PR} MERGED`, 10), feedback(first.reason), ...monitorEvent(`${PR} MERGED`, 1)]
  assert.equal(session({ entries: repeated }), null)
  assert.ok(session({ entries: [...repeated, ...monitorEvent('o/r#8 merged', 0)] }))
})

test('a report repeated after the list was rewritten is raised again', () => {
  const first = session({ entries: monitorEvent(`${PR} MERGED`, 20) })
  const entries = [...monitorEvent(`${PR} MERGED`, 20), feedback(first.reason), ...monitorEvent(`${PR} MERGED`, 1)]
  assert.ok(session({ entries, writtenMinutesAgo: 3 }))
})

test('the end of a monitor does not report its earlier events again', () => {
  const ended = delivered(notification('Monitor "watch" stream ended'))
  assert.equal(session({ entries: ended, report: `${PR} MERGED\n` }), null)
})

test('an agent report that quotes a watch is not a change', () => {
  const quoted = `<result><summary>Monitor "w" stream ended</summary><event>${PR} MERGED</event></result>\n`
  assert.equal(session({ entries: delivered(notification('Agent "x" finished', quoted)) }), null)
  assert.equal(session({ entries: delivered(notification('Agent "Fix Monitor flake" finished', `<event>${PR} MERGED</event>\n`)) }), null)
})

test('a notification the user queued by hand is not a change', () => {
  const entries = [{ type: 'attachment', timestamp: ago(10), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: watchDone } }]
  assert.equal(session({ entries, report: `${PR} MERGED\n` }), null)
})

test('a watch that ends still open, an agent report and a typed copy are not changes', () => {
  assert.equal(session({ entries: delivered(watchDone), report: `${PR} OPEN\n` }), null)
  assert.equal(session({ entries: delivered(watchDone), report: 'Tests passed, branches merged cleanly\n' }), null)
  assert.equal(session({ entries: delivered(watchDone) }), null)
  assert.equal(session({ entries: delivered(notification('Agent "x" finished', `<event>${PR} MERGED</event>\n`)) }), null)
  assert.equal(session({ entries: [prompt(watchDone, { timestamp: ago(10) })], report: `${PR} MERGED\n` }), null)
})

test('a change made by a subagent of this session counts', () => {
  assert.ok(session({ entries: [], subagentEntries: ran('gh pr create'), writtenMinutesAgo: 30 }))
})

test('the newest change is the one raised, whoever made it', () => {
  const entries = ran('gh pr create', { minutes: 20 })
  assert.match(session({ entries, subagentEntries: ran('gh pr merge 7', { id: 'toolu_sub', minutes: 1 }) }).reason, /toolu_sub/)
})

test('the newest change wins over the most recently written subagent transcript', () => {
  const subagents = [
    { name: 'agent-old.jsonl', entries: ran('gh pr create', { id: 'toolu_old', minutes: 9 }), minutesAgo: 1 },
    { name: 'agent-new.jsonl', entries: ran('gh pr merge 7', { id: 'toolu_new', minutes: 3 }), minutesAgo: 2 },
    { name: 'agent-quiet.jsonl', entries: ran('ls', { id: 'toolu_ls', minutes: 0 }), minutesAgo: 0 }
  ]
  assert.match(session({ entries: [], subagents }).reason, /toolu_new/)
})

test('a later read subagent transcript neither replaces a newer change nor clears it', () => {
  const subagents = [
    { name: 'agent-a.jsonl', entries: ran('gh pr merge 7', { id: 'toolu_a', minutes: 2 }), minutesAgo: 0 },
    { name: 'agent-b.jsonl', entries: ran('gh pr create', { id: 'toolu_b', minutes: 9 }), minutesAgo: 1 },
    { name: 'agent-c.jsonl', entries: ran('ls', { id: 'toolu_c', minutes: 1 }), minutesAgo: 1.5 }
  ]
  assert.match(session({ entries: [], subagents }).reason, /toolu_a/)
})

test('a subagent transcript older than the list does not stop the newer ones being read', () => {
  const subagents = [
    { name: 'agent-a.jsonl', entries: ran('gh pr create', { minutes: 45 }), minutesAgo: 40 },
    { name: 'agent-b.jsonl', entries: ran('gh pr merge 7', { id: 'toolu_b', minutes: 2 }), minutesAgo: 1 }
  ]
  assert.match(session({ entries: [], subagents, writtenMinutesAgo: 30 }).reason, /toolu_b/)
})

test('a subagent transcript written before the latest change is not read', () => {
  const entries = ran('gh pr create', { minutes: 10 })
  const subagents = [{ name: 'agent-1.jsonl', entries: ran('gh pr merge 7', { id: 'toolu_sub', minutes: 1 }), minutesAgo: 20 }]
  assert.match(session({ entries, subagents }).reason, /toolu_1\]/)
})

test('only subagent transcripts written since the list are read', () => {
  const subagentEntries = ran('gh pr create', { minutes: -5 })
  assert.equal(session({ entries: [], subagentEntries, writtenMinutesAgo: 1, subagentMinutesAgo: 30 }), null)
  assert.equal(session({ entries: [], subagentEntries, subagentName: 'agent-1.meta.json' }), null)
})

test('an unreadable subagent transcript does not hide the session own change', () => {
  assert.ok(session({ subagentName: 'broken.jsonl', subagentEntries: null }))
  assert.ok(session({ subagentName: 'gone.jsonl', subagentLink: true }))
})

test('a list it cannot stat keeps it quiet', () => {
  assert.equal(session({ brokenList: true }), null)
})

test('only Bash calls count, and only a result marked as an error fails them', () => {
  const monitor = call('gh pr merge 7')
  monitor.message.content = [{ type: 'tool_use', id: 'm', name: 'Monitor', input: { command: 'gh pr merge 7' } }, ...call('ls', { id: 'b' }).message.content]
  assert.equal(session({ entries: [monitor] }), null)
  const printed = result()
  printed.message.content[0].content = '[pending-stale other]'
  assert.ok(session({ entries: [call('gh pr merge 7'), printed] }))
})

test('a call longer than a read chunk is found', () => {
  const body = 'x'.repeat(9 * 1024 * 1024)
  for (const command of [`gh pr create -b "${body}"`, `url="$(gh pr create -b '${body}')"`, `gh pr create -F - <<EOF\n${body}\nEOF`]) {
    assert.ok(session({ entries: ran(command) }), command.slice(0, 20))
  }
})

test('it never blocks while already continuing from a stop hook', () => {
  assert.equal(session({ input: { stop_hook_active: true } }), null)
})

test('each change is raised once, and the next change is raised again', () => {
  const first = session({ writtenMinutesAgo: 30 })
  const ignored = [...ran('gh pr create'), feedback(first.reason)]
  assert.equal(session({ entries: ignored, writtenMinutesAgo: 30 }), null)
  const later = [...ignored, ...ran('gh pr merge 7', { id: 'toolu_2', minutes: 1 })]
  assert.match(session({ entries: later, writtenMinutesAgo: 30 }).reason, /\[pending-stale toolu_2\]/)
})

test('the blocking error attachment alone also counts as raised', () => {
  const attachment = { type: 'attachment', timestamp: ago(5), attachment: { type: 'hook_blocking_error', blockingError: { blockingError: 'x [pending-stale toolu_1]' } } }
  assert.equal(session({ entries: [...ran('gh pr create'), attachment] }), null)
})

test('a marker that only shows up in tool output does not silence it', () => {
  const printed = { type: 'user', timestamp: ago(5), message: { content: [{ type: 'tool_result', tool_use_id: 'z', content: '[pending-stale toolu_1]' }] } }
  assert.ok(session({ entries: [...ran('gh pr create'), printed] }))
})

test('it is silent for sub-agents, headless runs and review sessions', () => {
  assert.equal(session({ input: { agent_id: 'a1' } }), null)
  assert.equal(session({ entries: ran('gh pr merge 7').map(entry => ({ ...entry, entrypoint: 'sdk-cli' })) }), null)
  const review = prompt(`<command-message>microlink-loop-review</command-message>\n<command-name>/microlink-loop-review</command-name>\n<command-args>${PR}</command-args>`)
  const transcript = [prompt('<command-name>/model</command-name>'), review, ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n')
  assert.equal(session({ transcript }), null)
})

test('a review session stays silent whatever local command came before the review', () => {
  for (const command of ['goal', 'mcp', 'plugin', 'compact', 'resume']) {
    const local = prompt(`<command-name>/${command}</command-name>`)
    const review = prompt('<command-message>loop-review</command-message>\n<command-name>/loop-review</command-name>')
    const output = prompt('<local-command-stdout>ok</local-command-stdout>')
    const transcript = [local, output, review, ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n')
    assert.equal(session({ transcript }), null, command)
  }
})

test('a review typed as text is silent, whatever bookkeeping entries came first', () => {
  const bookkeeping = [
    prompt('<command-name>/goal</command-name>', { isMeta: true }),
    prompt('hello', { isMeta: true }),
    { type: 'progress', data: { type: 'user' }, message: { content: 'hello' } },
    result(),
    { ...result(), message: { content: [...result('toolu_2').message.content, ...result('toolu_3').message.content] } }
  ]
  for (const typed of [`/loop-review ${PR}`, `/microlink-loop-review ${PR}`, '/loop-review']) {
    const transcript = [...bookkeeping, prompt(typed), ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n')
    assert.equal(session({ transcript }), null, typed)
  }
})

test('a review session stays silent after shell commands and task notices before the review', () => {
  const review = prompt(`<command-message>microlink-loop-review</command-message>\n<command-name>/microlink-loop-review</command-name>\n<command-args>${PR}</command-args>`)
  for (const preamble of ['<bash-input>git status</bash-input>', '<bash-stdout>clean</bash-stdout><bash-stderr></bash-stderr>', '<task-notification>done</task-notification>']) {
    const transcript = [prompt(preamble), review, ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n')
    assert.equal(session({ transcript }), null, preamble)
  }
})

test('a first prompt from a person counts, whatever text it starts with', () => {
  const review = prompt('<command-message>loop-review</command-message>\n<command-name>/loop-review</command-name>')
  const typed = prompt('<task-notification>done</task-notification> what does this mean?', { origin: { kind: 'human' } })
  assert.ok(session({ transcript: [typed, review, ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n') }))
})

test('a first prompt that quotes the review command tags is held to the rule', () => {
  const quotes = [
    '<command-message>loop-review</command-message> is what the tab shows, why?',
    `<command-message>loop-review</command-message>\n<command-args>${PR}</command-args>`,
    '<command-message>loop-review</command-message>\n<command-name>/loop-review</command-name>\nwhy did this skip?'
  ]
  for (const quoted of quotes) {
    const transcript = [prompt(quoted, { origin: { kind: 'human' } }), ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n')
    assert.ok(session({ transcript }), quoted)
  }
})

test('a first prompt from a person that is only an image is held to the rule', () => {
  const review = prompt('<command-message>loop-review</command-message>\n<command-name>/loop-review</command-name>')
  const image = prompt([{ type: 'image', source: {} }], { origin: { kind: 'human' } })
  assert.ok(session({ transcript: [image, review, ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n') }))
})

test('a typed command that only starts with the review name is held to the rule', () => {
  for (const typed of [`/microlink-loop-review-notes ${PR}`, `/loop-reviewer ${PR}`]) {
    const transcript = [prompt(typed), ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n')
    assert.ok(session({ transcript }), typed)
  }
})

test('a first prompt that pastes a review command into other text is held to the rule', () => {
  const pasted = prompt(`<pasted_content>\n<command-message>loop-review</command-message>\n<command-name>/loop-review</command-name>\n</pasted_content>\nwhy?`)
  assert.ok(session({ transcript: [pasted, ...ran('gh pr merge 7')].map(entry => JSON.stringify(entry)).join('\n') }))
})

test('the pending panel tells a review session by the same rule', () => {
  const ruleOf = path => readFileSync(path, 'utf8').match(/^const (?:REVIEW_PROMPT|PREAMBLE_PROMPT|HUMAN_ORIGIN) = .*$/gm)
  const hook = ruleOf(HOOK)
  assert.equal(hook.length, 3)
  assert.deepEqual(ruleOf(join(HOOKS_DIR, '..', '..', 'mods', 'pending-panel', 'hooks', 'register.tsx')), hook)
})

test('a working session that runs a review later is still held to the rule', () => {
  const later = prompt('<command-name>/microlink-loop-review</command-name>')
  assert.ok(session({ entries: [later, ...ran('gh pr merge 7')] }))
})

test('it fails open on anything it cannot read', () => {
  assert.equal(session({ input: 'not json' }), null)
  assert.equal(session({ input: 'null' }), null)
  assert.equal(session({ input: { transcript_path: '/nonexistent.jsonl' } }), null)
  assert.equal(session({ input: { transcript_path: undefined } }), null)
  assert.equal(session({ input: { session_id: '../../etc' } }), null)
  assert.equal(session({ transcript: '\u0000\u0001 garbage "name":"Bash" gh pr create\n{"half":' }), null)
})

test('a change is found across read chunks, beyond lines larger than a chunk', () => {
  const huge = { type: 'attachment', timestamp: ago(8), blob: 'x'.repeat(9 * 1024 * 1024) }
  assert.ok(session({ entries: [...ran('gh pr create'), huge], writtenMinutesAgo: 30 }))
  assert.ok(session({ entries: [...ran('gh pr create'), huge] }))
  assert.equal(session({ entries: [...ran('gh pr create'), huge], writtenMinutesAgo: 9 }), null)
})

test('a line longer than a chunk that is still being written is read whole', () => {
  const unfinished = ran(`gh pr create -b "${'x'.repeat(9 * 1024 * 1024)}"`)[0]
  assert.ok(session({ transcript: [prompt(), unfinished].map(entry => JSON.stringify(entry)).join('\n') }))
})

test('a call split between two read chunks is still found', () => {
  const lines = [prompt(), ...ran('gh pr create')].map(entry => JSON.stringify(entry))
  const chunkBytes = 4 * 1024 * 1024
  const afterCall = `${lines[2]}\n`.length
  const padding = 'x'.repeat(chunkBytes - afterCall - Math.floor(lines[1].length / 2) - 1)
  assert.ok(session({ transcript: `${lines.join('\n')}\n${padding}\n` }))
})
