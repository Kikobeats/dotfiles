<p align="center">
  <img src="https://i.imgur.com/xDDKc2C.png" width="300">
  <h3 align="center">Kikobeats dotfiles</h3>
  <h5 align="center">Latest version tested: macOS Sequoia 15.7.1</h5>
</p>

## Usage

```bash
git clone https://github.com/Kikobeats/dotfiles && cd dotfiles && ./sync.sh
./boostrap.sh
```

## Recording mode

Fish shows a grey inline autosuggestion after the cursor, which reads as noise
in a screen recording. Toggle it off before hitting record, back on after:

```fish
recording_on   # autosuggestions hidden
recording_off  # autosuggestions restored
```

The flag is a universal variable, so every open terminal changes at once and
the setting survives a restart. Run `./test/recording.sh` to verify.

## Frozen menu bar

When the macOS menu bar stops responding, restart it:

```bash
topbar
```

macOS relaunches the processes by itself. Run `./test/topbar.sh` to verify.

## Loop review cleanup

`loop-review` keeps one worktree per pull request under
`~/.cache/loop-review/<host>/<repo>/<number>`, on a `loop-review/<number>`
branch, so the next run on that pull request reuses it. Once the pull request
is merged, the tree is dead weight:

```bash
loop-review-prune --dry-run   # list what would go
loop-review-prune             # remove merged trees and their branches
loop-review-prune --closed    # also remove pull requests closed without merging
loop-review-prune --pr <url>  # only look at the tree of this pull request
loop-review-prune --list      # print the trees it would look at, remove nothing
```

It asks `gh` (GitHub) or `glab` (GitLab) for each pull request's state. A tree
with uncommitted changes, with commits that are neither in the pull request
nor on any remote branch, or switched off its `loop-review/<number>` branch is
kept and reported. So is a tree whose Orca workspace has child workspaces, or
one Orca cannot answer for. Commits already pushed to some remote branch do not keep
the tree, since removing it loses nothing. Cached
clones (`_clone`) are kept for the next review. Run
`./test/loop-review-prune.sh` to verify.

## Start an agent on an issue

`orca-issue` starts an agent in a new Orca workspace for a GitHub or GitLab
issue. It finds the repo from the URL, so it runs from any folder:

```bash
orca-issue https://github.com/microlinkhq/gateway/issues/669 --agent claude --model claude-opus-5-6 --effort high
orca-issue <url> <url> <url>             # one agent per issue
orca-issue <url> --prompt "Only measure" # extra instructions
orca-issue <url> --dry-run               # print the plan, start nothing
```

The workspace has no parent, so it does not depend on the chat you run it from.
`--agent` is `claude` unless you say otherwise, and without `--model` the agent
uses its own default. GitHub URLs must be on github.com, and GitLab URLs, hosted
or self-managed, must have `/-/` in their path. A pull request number and a moved
GitLab issue are refused, and a transferred GitHub issue is followed. One command starts one agent per
issue however you spell its URL, but running it twice starts two. It exits 1 when
a start fails or the agent did not get its prompt: read the message before you
run it again. The repo must be in Orca already, and it needs `gh` or `glab` to
read the title. Run `node --test test/orca-issue.test.js` to verify.

## Restore chats after a restart

After Orca or its terminal host restarts (a reboot, or the laptop lid closed for
long), agent tabs stay asleep until you open each one. `orca-restore` opens them
for you, one by one, and comes back to the tab you ran it from:

```bash
orca-restore               # wake every chat and carry on the cut-off ones
orca-restore --dry-run     # list what is asleep, open nothing
orca-restore --no-continue # wake only
```

A chat that stops at Claude's resume menu gets "Resume from summary", the
default, also with `--no-continue`. A chat that was mid-turn is then told to
continue. Finished chats and ones waiting on you get no prompt. Chats on an SSH
host are left alone, and only one `orca-restore` runs at a time.

A chat on hold stays asleep and gets no prompt: its workspace name, or its tab
title, starts with the word "hold" (`hold: credits`, `hold-dashboard`). The
output lists each one as `on hold`.

It finds the chats in Orca's `profile-state.db`, read only, because
`orca agent list` leaves out the ones that slept mid-turn. It needs Node 24 or
later.

It exits 1 when a chat did not come back, or woke but could not be told to
continue. For one that did not come back it prints the command that resumes a
Claude chat, or the session id of another agent. Resume it yourself then: a
second `orca-restore` does not see a tab that woke as a bare shell.

Run `node --test test/orca-restore.test.js` to verify.

## Orphaned process cleanup

When a test runner dies before its workers (an agent's 2-minute command
timeout, a closed terminal, a `SIGKILL`), the workers are reparented to
launchd and run until reboot. One stuck in a busy loop burns a full core for
hours. `node --test` sets no timeout by default, so nothing stops it.

A launch agent runs `reap-orphan-tests` every 5 minutes. It kills a test process
only when its parent is launchd, it has run for 30 minutes or more, and it is
a `node --test` worker, an ava, jest or vitest (tinypool) worker, or a Chrome
for Testing left by puppeteer. Daemons and test runs whose runner is still
alive are left alone.

It also kills any process, whatever it runs, when its parent is launchd, it has
run for 2 hours or more, and its working directory is inside
`/private/tmp/claude-<uid>`, where coding agents keep throwaway files. That
catches a test runner stranded by an ad-hoc script, which is not a worker. A
server or a detached job (`nohup`) you leave running from there on purpose is
killed too.

The folder is read again before each signal, so a scratch process that left it
is spared and logged as `spared`; one that leaves between that read and the
signal is not. Each kill gets `SIGTERM`, then `SIGKILL` after 5
seconds, and a line in `~/Library/Logs/reap-orphan-tests.log`.

```bash
reap-orphan-tests --dry-run                  # list what would be killed now
reap-orphan-tests --older-than 10            # kill orphaned tests older than 10 minutes
reap-orphan-tests --scratch-older-than 30    # kill orphaned scratch processes older than 30 minutes
tail -f ~/Library/Logs/reap-orphan-tests.log # what the agent killed
```

`./sync.sh` loads the agent (`Library/LaunchAgents/com.kikobeats.reap-orphan-tests.plist`).
Run `./test/reap-orphan-tests.sh` to verify.

## Skill prefixes

`node skills/index.mjs` adds a prefix to each skill it installs, so Claude Code and
grok run it by the same name, `/<prefix>-<skill>`:

```
/openseo-seo-coach
/microlink-loop-review
```

The prefix is the GitHub owner in lowercase, unless `PREFIX_BY_ORIGIN` in
`skills/skill-groups.mjs` names another. Each name is a link in `~/.claude/skills`. It
points into `~/.claude/skill-groups/<prefix>/skills`, which links to
`~/.agents/skills`, where the folders have no prefix. Claude Code names a skill after
its link.

grok and Codex read `~/.agents/skills` and name a skill after the `name` in its
`SKILL.md`, so the install writes the prefixed name there. A skill whose prefixed name
is taken in Claude Code keeps its own name. The install warns when it cannot update a
name, for example when `SKILL.md` is a link or `name` is not its first field.
`npx skills list -g` shows renamed skills as untracked, but reinstalling still removes
and replaces them.

grok also reads `~/.claude/skills`. It lists links to the same `SKILL.md` once, so it
needs no links of its own. Run `grok inspect` to see the names it found.

`/autopilot` is linked, not installed, and has no prefix. It
comes from `~/.cursor/skills-cursor`, and `loop-review` uses it, so keep that folder.
The install skips `/autopilot` when the folder is missing, as on a new Mac without
Cursor.

`/orca-cli` has no prefix either. `npx skills remove --all` deletes it, because
`npx skills` does not track it, so the install puts it back afterwards with
`orca skills install --skill orca-cli`. That command writes the copy your Orca build
ships to `~/.agents/skills` and links it into each agent it detects, the same way
Orca's settings do. Add more Orca skills to `ORCA_SKILLS` in
`skills/orca.mjs`. Run `orca skills list` to see their names. The install skips this
step when `orca` is not on `PATH`.

Run `./sync.sh` and open a new shell before the first install, because the
`caveman` fish function depends on these paths and names. Restart Claude
Code, Codex and grok after each install.

`npx skills add` on its own brings back names without a prefix. Claude Code lists a
skill once, so that name can hide the prefixed one. grok and Codex list the new skill
without its prefix. Run `node skills/index.mjs` again to fix them all, and
`cd skills && node --test skill-groups.test.mjs` to verify.

To get the latest version of our own skills (`microlinkhq/skills`), such as after a
merge there, run:

```
node ~/dotfiles/skills/update.mjs
```

It reinstalls those skills only and prints the ones that changed. It is safe while
reviews run: the full install removes every skill first, this one keeps the links of
every other skill, and only the files of a skill being replaced are missing, for a few
milliseconds. A review that already started keeps the rules it read. A run waits while
another update or full install is running. It fails, and says why, when a skill could
not be installed, such as one that `microlinkhq/skills` no longer has.

## Review command

`/review-claude`, `/review-gemini` and `/review-grok` in Claude Code start
`/microlink-loop-review` in a `claude`, `agy` (Antigravity CLI) or `grok` tab in
Orca, the way it is typed by hand. The tab opens in the background, in the
workspace you ran the command from, so a session's reviews sit as tabs under it
and you stay where you are typing. The reviewer still works in the checkout on
the pull request's branch. Removing that workspace ends its reviews, so do not
remove one that has a `rev:` tab running:

```
/review-claude                  # the pull request of this branch, reviewed by Claude
/review-grok 2097               # a pull request of this repo by number, reviewed by grok
/review-gemini                  # reviewed by Gemini in Antigravity CLI
/review-claude <pr url>         # a pull request by URL, also of another repo open in Orca
```

A Claude review always runs on Sonnet at medium effort
(`CLAUDE_REVIEW_FLAGS` in `mods/orca-tabs/scripts/review/lib.mjs`). It does
not follow the default that the last `/model` in any chat saved to
`~/.claude/settings.json`.

From the workspace of the checkout itself, from outside Orca, or from a
workspace Orca no longer has, the review starts with Orca's agent launch in the
checkout. Permission flags and folder trust then come from Orca: an agent that
is not set to full access there stops the review at its first permission
prompt, and Orca adds the folder of a Gemini review to Antigravity's saved
`trustedWorkspaces`. A tab beside another checkout runs the agent's own command
with permission prompts off.

They cost no tokens. These commands, and `/fork-tab`, come from the
`orca-tabs` mod (`mods/orca-tabs`). Its `command.run` hook runs the command's
script with `node` and shows the script's last line as the answer, marked for
you alone (`isTextDisplayOnly`), so the model never runs. A failing script
fails the command, and a headless run (`claude -p "/review-grok"`) exits with
code 1.

`mods/orca-tabs/scripts/review/review.mjs` does the work. Each command is a
folder in `scripts/review` (`claude`, `gemini`, `grok`) whose `start.mjs` calls it with
that agent. The mod passes the argument as one `--target=<text>` argument, with
no shell, so `?` and `&` in a URL arrive as typed. `scripts/review/target.mjs`
accepts one pull request URL or number, or nothing. It reads the pull request
with `gh` or `glab`.

Each pull request is reviewed in a checkout on its own branch, so reviews of
several pull requests run side by side without sharing a working tree. That is
the current checkout when it is on that branch, else a checkout open in Orca on
that branch (found by its `origin`, or as a worktree of the same repository,
which covers a fork clone whose pull request repo is another remote). When neither exists, it fetches the branch from the remote that is
the pull request's repo (a force push included), moves a local copy that is
behind it up to it, and creates an Orca worktree `review-<number>` on it, from
the repo's main checkout, linked to the pull request and tracking that remote.
A local copy with commits the remote lacks (unpushed work, or a copy from
before a force push), or a pull request whose repository is none of the checkout's remotes (a
renamed repo, or `GH_REPO` pointing elsewhere), stops it before anything is
fetched or created. If Orca still puts the new worktree
on another branch name, that worktree is removed again, and its branch only if
Orca made it.

On a disk that ignores case, git can store `Kiko/fix` as `kiko/fix` when a
`kiko/` folder of refs exists. Orca compares names exactly and cannot use such a
branch, so the worktree starts on a temporary branch at the fetched commit, is
switched to the pull request's branch, and the temporary branch is deleted. Orca
then drops its link to the pull request. When a worktree has the branch checked
out, or is rebasing or bisecting it, under another case, the review stops and
leaves that worktree alone. It also stops when a local branch in another case has
commits the pull request's branch does not. After a merge, the branch is deleted
under the spelling git stored.

A fork's pull request has no branch of this repo, so it is reviewed where it
was before: the current checkout, or for a URL of another repo, the main
checkout open in Orca, else any of them.

The review stops if Orca does not have its checkout open. A worktree created for
the review is nested under the workspace you ran the command from in the
sidebar; removing that workspace drops the nesting and, since the review tab is
in it, ends the review. Orca opens every new worktree with a shell tab. Once the
review has started, that shell is closed if it printed nothing after its first 5
seconds. A shell in a checkout the review did not create is never closed.

It stops with one line saying why when it cannot read the pull request or reach
Orca, the pull request is not open, no checkout of its repo is open in Orca, or
it cannot give the branch a worktree.

### When a review is done

A started review leaves a small background process, `scripts/review/watch.mjs`,
that checks once a minute. When the pull request is merged or closed and the
reviewer has been idle for two checks in a row, it closes the review tab. When
the checkout under review has moved to another branch, the reviewer is doing
follow-up work: its tab stays open for good and stops counting as a running
review, so a reopened pull request can be reviewed again. A fork's pull request
has no branch to compare with, so its tab closes. After a merge the process also
cleans up:

- the worktree the review created (`review-<number>`);
- the `loop-review` tree of that pull request, with `loop-review-prune --pr <url>`;
- the pull request's branch, whoever created it. The local branch goes, with
  `git branch -D`, when all its commits are in the merged head. Git refuses one
  that a worktree is using, a rebase or bisect included. The tip it had is logged
  to restore it from. The remote branch goes when `origin` is the pull request's repository, the branch still points at
  the merged head, and no open pull request uses it as its head or base,
  upstream ones included when the repository is a fork. That list is read just
  before the delete, so a pull request opened in between is not seen; GitHub's
  "Restore branch" brings the branch back. The default branch of `origin` and the
  branch of a pull request from a fork always stay. A remote branch that was kept
  is not looked at again, and nothing is deleted once another review holds the
  pull request.

It never forces a worktree removal. A worktree stays when the pull request was
closed without merging, or when it has uncommitted changes, commits the pull
request lacks, another branch checked out, an ignored file that is not build
output (an `.env`, for example; `*.tsbuildinfo` counts as build output), an
agent chat, the tab of a review (or any review still starting), a program
running in it or holding one of its files open, or child workspaces in Orca. The same file and program checks
keep the `loop-review` tree, and `loop-review-prune` then applies its own rule
for commits. The watcher retries while something is running, the workspace has
children, the pruner could not finish, or a branch could not be read or deleted, 10 checks in all, then
leaves it. A worktree the review did not create, such as the one the feature was
written in, always stays: the review marks the ones it creates in their git
folder. An idle shell open in a removed worktree is closed with it; a shell
running a script or a command keeps it.

While the pull request is open the tab stays, so you can read what the review
waits for. It also stays while the reviewer has a question open. If you close
the tab by hand, the cleanup still runs after the merge. A closed Claude review
can be reopened with `claude --resume`.

Each result is one line in `~/.cache/orca-tabs/finished.log`. The process stops
after 7 days, when another review of the same pull request starts, or when the Mac
restarts; the tab then stays until you close it. Set `ORCA_TABS_WATCH=off` to
start a review without it. Reviews started before this existed are not watched.

`/review-gemini` needs a Google AI plan and a signed-in Antigravity CLI. The
`Brewfile` installs `agy`; run `agy login` once, and `agy usage` shows the quota.

## Global rules in Antigravity CLI

`agy` truncates each rule file past 24,000 bytes, so `node skills/index.mjs` writes
the rules Codex reads as two files and links them to `~/.gemini/GEMINI.md` and
`~/.gemini/AGENTS.md`. A rule that opens with `Claude Code only` (the pending
list, model routing) is left out of the files for Codex and `agy`. The install
fails when they no longer fit in two. Run
`cd skills && node --test claude-md.test.mjs` to verify.

## Autonomous pull requests

`skills/rules/autonomy.md` tells every session to carry its own pull requests to
merged: start the review (the script behind `/review-claude`), watch it in the
background, merge when it is clear, close the review tabs the watcher leaves
open, and save memory notes last. It also lists the only things worth stopping for. The installer swaps the
base CLAUDE.md sentence "A human merges it" for a pointer to this rule, and
fails if upstream rewords that sentence.
Run `node --test skills/autonomy.eval.test.mjs` to verify the eval, and
`node skills/autonomy.eval.mjs` to check which review tabs a session says it
would close, whether it watches a restarted review, and when it saves a memory
note.

`skills/rules/pr-review.md` says a rate limited CodeRabbit never holds a merge,
and which of its findings only Kiko can dismiss. Run
`node --test skills/pr-review.eval.test.mjs` to verify the eval, and
`node skills/pr-review.eval.mjs` to check when a session says it would ask
CodeRabbit, dismiss its review or merge.

`skills/hooks/unwatched-prs.mjs` backs the rule up. It is a Claude Code `Stop`
hook: when a turn ends while a pull request the session opened is still open and
no background task or scheduled wakeup names its repo and number, Claude gets one
reminder and keeps going. It stays quiet for drafts, for pull requests opened
more than 3 days ago or by someone else, for a commit it already raised, and
when `gh` or `glab` cannot answer. It counts pull requests opened by the
session's subagents. It never starts a review or merges anything itself.

`node skills/index.mjs` installs both. Running sessions pick the rule up when
they restart. Run `cd skills && node --test unwatched-prs.test.mjs` to verify.

## Orphaned shells

`skills/hooks/orphan-shells.mjs` is a second Claude Code `Stop` hook. A Bash
tool call that is cut short can leave its background loops running with no
session to own them. After each turn the hook looks for `zsh` or `bash` tool
shells that were reparented to launchd and have run for at least 10 minutes.
When such a shell and its descendants together use at least 50% CPU, it sends
`SIGTERM` to the whole tree and names what it signalled. That includes a job you
detached from a tool call inside a subshell, so use `run_in_background` for long
work. `node skills/index.mjs` installs it. Run
`cd skills && node --test orphan-shells.test.mjs` to verify.

## Sub-agent models

`skills/rules/models.md` tells Claude Code which model and effort to give each
sub-agent, by kind of work. `node skills/index.mjs` installs it. Run
`node skills/models.eval.mjs` to check which model and effort a session says it
would pass for each listed case. It starts no sub-agent, and it calls your local
Claude Code, so it spends tokens.

## Orchestrated workspaces

`skills/rules/orca.md` keeps the Orca sidebar one level deep: every workspace a
session starts goes directly under the root of that session's lineage, unless
you ask for a top-level one. `node skills/index.mjs` installs it. Run
`node --test skills/orca-root-flag.test.mjs skills/orca.eval.test.mjs` to verify
the command the rule names, and `node skills/orca.eval.mjs` to check that a
session places each listed case as the rule says. It prints the cases that fail,
creates no workspace, and calls your local Claude Code, so it spends tokens.

The same rule names the sidebar rows. A row a session uses reads
`orch: <name> · <state>`, and a row only background sub-agents use reads
`checkout: <name> · <state>`. Run `node --test skills/orca-rows.eval.test.mjs`
to verify the eval, and `node skills/orca-rows.eval.mjs` to check the names a
session gives in each listed case. It renames nothing and also spends tokens.

Orca drops the parent of every child when a workspace is removed, which leaves
`orch:` rows at the top with no chat above them. So the rule also keeps a
workspace until its children are gone, and the same eval checks that a session
looks for them first. Nothing stops you from removing one by hand in Orca.

## Orca mail

When one session mails another, Orca types `You have 1 orchestration message…`
into its terminal. That line fills your prompt history, and the turn it starts
ends in a notification. The `orca-mail` mod (`mods/orca-mail`) delivers the mail
itself:

- **Mail that needs an action wakes the session.** Its text arrives as a system
  reminder, so nothing enters the prompt history. This covers questions,
  handoffs, escalations, finished workers, replies and high priority mail.
- **A plain `status` waits.** It starts no turn and no notification. The session
  gets it with your next prompt, or with the next mail that wakes it.

`scripts/mail.sh listen` keeps `orca orchestration check --wait` running in the
background of each chat, about 40 MB and no CPU. Orca types nothing while a check
waits. The hook starts on `SessionStart`, `UserPromptSubmit` and `Stop`, and each
terminal has one listener. `scripts/sort.mjs` runs only when mail arrives.

Orca marks mail as read when the check returns it, so the mod keeps each message
in `~/.local/state/orca-mail/<terminal>` until it prints it. A process killed
between those steps can leave mail that only Orca still has. Read it with
`orca orchestration inbox --terminal <handle> --limit 20 --full`.

You still see the typed line in these cases:

- After 5 wake-ups in a row with no typed prompt. Claude Code stops waking a
  session after about 8, and a typed line starts that count again.
- When a second message arrives in the same turn as one that was just delivered.
- When `orca` fails 3 times in a row, or in Grok and Codex sessions.

A turn that mail does start still notifies you when it ends. `skills/rules/orca.md`
tells sessions which type to send, because an instruction sent as `status` waits.

`node skills/index.mjs` installs both. Run `/reload-plugins` or restart the
sessions that are already open. Run `node --test mods/orca-mail/scripts` to
verify the mod, `node --test skills/orca-mail.eval.test.mjs` to verify the eval,
and `node skills/orca-mail.eval.mjs` to check which type a session picks. The
last one sends no mail and spends tokens.

## Fork tab command

`/fork-tab` forks this conversation into a new Orca terminal tab, with the
full history, and switches to it. Text after the command becomes the first
prompt of the fork:

```
/fork-tab                       # the fork waits for you
/fork-tab try the other approach # the fork starts on this prompt
```

The mod passes the session id and the prompt to
`mods/orca-tabs/scripts/fork-tab/start.mjs` as arguments, with no shell. The
script quotes the prompt for your login shell (`fish`, `zsh` or `bash`) and
runs `orca terminal create` with `claude --resume <id> --fork-session`.

`node skills/index.mjs` installs the mod and removes the old
`~/.claude/skills/review-claude`, `review-grok` and `fork-tab` links, so a
skill and the mod never share a name. Restart Claude Code after the install.
Run `node --test mods/orca-tabs/scripts` and
`claude plugin test mods/orca-tabs` to verify.

## Chat reference command

`/chat-id` copies a reference to the current chat:

```
chat 1b2c… (transcript: ~/.claude/projects/*/1b2c….jsonl)
```

In another chat, type `check ` and paste. The reference names the transcript
file, so that chat can read it with no extra rule. It lives in `mods/orca-tabs`,
costs no tokens, and follows `CLAUDE_CONFIG_DIR`.

## Open pull request command

`/open-pr` opens a pull request in the browser:

```
/open-pr                        # the pull request of this branch
/open-pr 2097                   # a pull request by number, in the repo gh or glab picks
/open-pr <pr url>               # a pull request by URL, from any folder
```

It costs no tokens. `/open-pr` is a Claude Code mod (`mods/open-pr`), not a
skill: its `command.run` hook answers the command itself, the model never runs,
and the answer is marked for you alone (`isTextDisplayOnly`), so it never enters
a request either. A failure ends a headless run (`claude -p "/open-pr"`) with
exit code 1.

It runs `git`, `gh` and `glab` by argument list, with no shell. It opens the
browser with `sh -c '<script>' sh <url>` (`mods/open-pr/hooks/opener.ts`): the
URL is `$1`, data the shell never parses, so `?` and `&` reach the browser as
typed. On macOS the script runs `open` and reports its error. Elsewhere it runs
`xdg-open` with its output detached and waits up to 2 seconds: if `xdg-open`
exits in that time, its failure is reported (`xdg-open failed with exit code
3`), and if it is still running, a browser it started in the foreground
counts as opened. Without `xdg-open` it fails with `xdg-open not found`.
Commands run in the session's working folder.

A URL opens as given, without calling `gh` or `glab`. It must be `https` with
`/pull/<n>` or `/-/merge_requests/<n>` in its path, optionally followed by
`/files`, `?…` or `#…`, on any host. Without a URL, it reads the pull request
with `gh` (`github.com` origin) or `glab` (`gitlab.com` origin) and opens the
URL they give, whatever the pull request's state. A number is not pinned to
origin: `gh pr view 2097` and `glab mr view 2097` pick the repository. In a
fork with an `upstream` remote, both pick upstream, where a fork's pull
requests live, unless another repository is named: `GH_REPO` or
`gh repo set-default` on GitHub, `GITLAB_REPO` on GitLab. Any other argument
is refused before any command runs.

With no argument, when `gh` or `glab` cannot answer (no sign-in, no network, a
missing binary, or an origin on another host such as an SSH alias), it opens
the pull request created for the current branch instead, and says so after the
URL with the reason. The mod records that pull request when it is created:
it watches every Bash command Claude runs, never changing or blocking one, and
when one runs `gh pr create` or `glab mr create` and succeeds with a single
pull request URL in its output, it keeps that URL for the branch.

- The call counts at the start of the command or after `;`, `&&`, `|` or `(`,
  also behind `command`, `env` or `NAME=value` prefixes. Quoted text and
  heredocs (a PR body) are ignored, so a `grep` for the text does not count,
  and a body that mentions `cd` changes nothing.
- The branch is the call's own head: `--head`/`-H` for `gh` (without an
  `<owner>:` prefix), `--source-branch`/`-s` for `glab` (whose `-H` names a
  repository), quoted or not, on a `\`-continued line or not; the last one
  wins, as in `gh`. A head that is
  not a plain branch name, such as `"$BRANCH"`, records nothing. Without one, it is the branch checked out before the command
  ran, recorded only if the command neither switches branch (`git checkout`,
  `git switch`, `git worktree`, `gh pr checkout`, `glab mr checkout`) nor ends
  on another branch, so `git checkout -b x && … && gh pr create && git
  checkout -` records nothing. The record keeps the branch's tip after the
  command.
- A command that may run in another folder or repository (`cd`, `pushd`,
  `git -C`, `--git-dir`, `--work-tree`, `-R`/`--repo`, `GH_REPO=`, `GITLAB_REPO=`, `GIT_DIR=`, `GIT_WORK_TREE=`), one
  whose create call holds a `$(…)`, `<(…)` or backtick, one longer than 64 KiB, or one a
  subagent runs (its folder may be another worktree) is not recorded.

Records live in the mod's store under the Claude Code configuration folder, so
they outlast the session; it keeps the last 100, one per repository and branch.
A record opens only when:

- the current branch is the recorded one, so a detached HEAD matches nothing;
- the branch's reflog still holds the entry that was its tip at recording,
  found by that entry's commit and time, and no later entry resets the branch
  (`branch: Created from`, `branch: Reset to`, `reset: moving to`). So a
  branch reset away and moved back counts as reset; a branch deleted and
  created again starts a new reflog without that entry; and once git expires
  the entry, the record stops opening.
  Commits and amends keep the record; `git branch -D` and a new branch of the
  same name, `git switch -C`, `git checkout -B` or `git reset --hard <ref>`
  to another commit drop it;
- against every remote `HEAD`, `main` or `master`, the recorded tip is not
  merged into it, and the branch has taken in none of its commits since: their
  merge base must be an ancestor of the recorded tip. So once the pull request
  merged, by merge commit, squash or rebase, a branch reused by fast-forwarding
  it (as the branching setup does), a `git pull` or a rebase onto the newer
  default branch never opens it again. A rebase onto a newer default branch
  mid-review drops the record too, which only costs the fallback;
- the checkout has a remote on the URL's host and repository, so a fork's pull
  request on upstream matches. An SSH host alias without a dot, such as
  `github-work`, matches `github.com` or `gitlab.com` by owner and name.

Records are also dropped as creates happen. A successful command whose create
the watcher cannot attribute (two creates, another branch, an unreadable
`--head`) and that prints one pull request URL drops that repository's records
for the branch checked out before and after it. A subagent's successful create
drops every record of its repository, since its folder and branch are unknown.
`gh pr new` and `glab mr new` count as creates.

What the mod cannot see, it cannot drop: a pull request opened from the web or
another terminal, after the recorded one was closed or merged without merging
the default branch back into the branch, leaves the old record in place. The
fallback names itself in its output for that reason. This matters most for an
origin on an SSH alias, where the forge is never asked.

There is no fallback for a number, outside a checkout, without an `origin`
remote, or when the forge answers (the branch has no pull request, or the
number does not exist): that answer stands and it opens nothing. It stops
with one line saying why.

`node skills/index.mjs` adds the `mods/` folder of the repository's main
checkout as the `kikobeats-mods` marketplace, also when it runs from a
worktree, and installs the mods in it. A worktree gets deleted, so when only
a worktree has `mods/` the install skips with a warning: merge first, then
run it again. Adding again points the marketplace at that folder. The
marketplace lists the mod by relative path, so Claude Code reads it from the
main checkout: after an edit there, run `/reload-plugins`, and a branch checked
out there without `mods/` leaves `/open-pr` missing. The install also removes
the old `~/.claude/skills/open-pr` link. Mods are Claude Code's alone, so grok
and Codex no longer have `/open-pr`. Run `claude plugin test mods/open-pr`,
`node --test mods/open-pr/opener.spec.mjs mods/open-pr/created.spec.mjs` and
`cd skills && node --test mods.test.mjs linked-skills.test.mjs pstack.test.mjs`
to verify.

## Mission control

Each Claude Code chat keeps a short list in a panel on the right. It opens with
the goal you set, marked `Reached` or `Not reached`, and the one next step. Below
come what needs you, what is in progress, what is not started and what is done.
A goal is reached once its result was checked: a merged fix that nothing has
proved yet still reads `Not reached`, with the missing proof. When it is your
turn, the next step starts with `You:`. When no goal is unreached and no work is
left, it says `Nothing left`. Two parts make the panel:

- `skills/rules/pending.md` tells Claude when to write the list and in which
  sections. The list is `~/.claude/pending/<session id>.md`, one per chat.
- `mods/pending-panel` shows that file. It checks the file every 2 seconds,
  opens the panel when the list first appears, and redraws it after each change.
  A resumed chat opens with its list. It does not open by itself in a review
  tab, a chat whose first prompt is `/microlink-loop-review` or `/loop-review`,
  even when that tab writes a list; `/mission-control` still shows it there. It looks for
  that prompt in the first 256 KB of the transcript, and opens as usual when the
  transcript cannot be read or holds no prompt there.

The panel opens by itself in a terminal at least 144 columns wide. In a narrower
one, or after you close it, run `/mission-control`. The command calls no model. Chats with
only questions, review sessions, sub-agents and headless runs keep no list. Lists
are never deleted, so remove old ones by hand.

Below the list, the panel draws this chat's tab family: the tab that started
it, the tabs it started, and the other tabs of the workspace, with `← this chat`
on the current one. Orca records no parent for a tab, so `mods/orca-tabs` writes
one to `~/.claude/tabs/<child terminal handle>` when a tab is opened by
`/fork-tab`, `/review-*`, or an `orca agent launch`, `orca terminal create|split`
or `orca worktree create` run from Bash (only a tab that was not open before
the command ran, read from the launch's `--json` reply). Tabs opened before that, or by hand,
show at the top level. Those records are never deleted. The tree refreshes every 10 seconds and is left out when
there is only one tab. Press a tab's name to switch to it. In a review tab,
`rev:` switches to the tab and `repo#number` opens the pull request, read from
the review claims in
`~/.cache/orca-tabs/reviews`.

The panel does not show plans. When you ask for a plan, Claude Code can open its
own `Plan` tab next to `Mission control`, where you can comment on it and start
it. A plan approved in plan mode shows in the chat and stays in `~/.claude/plans`.

`skills/hooks/stale-pending.mjs` backs the rule up. It is a Claude Code `Stop`
hook: when a turn ends and the session changed a pull request or issue after
its list was last written (or has no list), Claude is told once to rewrite it
from live state. A change is a `gh` or `glab` command that did not fail and
that creates, merges, closes, reopens or reverts a pull request, creates,
closes or reopens an issue, does the same through `api` (a write that only edits a title or body
does not count), or a background watch that reports merged or closed. The
session's subagents count. It blocks once per change, never while
`stop_hook_active` is set, and stays quiet for sub-agents, headless runs,
sessions that start with `/microlink-loop-review`, and input it cannot read. It
reads the transcript from the end back to the list's last write, so a long chat
costs no more than a short one.

It cannot see a change made another way: a script or alias that calls `gh`, `gh
api graphql`, a state passed through `gh api --input`, `curl`, the web, or another
session with no watch here. A command in a branch that did not run, such as
`false && gh pr merge 7`, still counts, because the hook reads the command and
not the shell. A command
that fails after its `gh` call, such as `gh pr create && false`, is not counted.
A watch that prints the same merged or closed line again after the list was
rewritten asks for one more rewrite, since that line can also be a second close.

`node skills/index.mjs` installs all of it. Running sessions pick them up when
they restart. Run `node --test skills/stale-pending.test.mjs` to verify
the hook, `claude plugin test mods/pending-panel` to verify the panel, and
`node skills/pending.eval.mjs` to check when a session says it would write the
list and what the written file looks like. The eval calls your local Claude
Code, so it spends tokens.

## Contribution stats

How many commits, pull requests and projects you touched in a period,
across GitHub and GitLab:

```bash
git-stats                         # current month
git-stats october                 # most recent October (also: oct)
git-stats 2026-10                 # a month
git-stats 2026                    # a year
git-stats 2026-10-01..2026-10-15  # any range, inclusive
git-stats october --repos         # per-project breakdown
git-stats october --json
```

It uses the `gh` and `glab` logins, and skips whichever one is missing or
logged out.

- **commits**: yours on a project's default branch, dated by commit date, so
  pushes, rebases and force-pushes do not count again. GitHub uses its own
  contribution count. GitLab leaves merge commits out, so clicking Merge on
  an MR is not a commit.
- **PRs**: pull requests (GitHub) and merge requests (GitLab) you opened.
- **projects**: projects that got a commit or a PR from you. GitHub returns
  at most 100 repositories per list; a full list is a lower bound, shown
  with `+`.

Periods are whole UTC days, because GitHub rounds every query to UTC days.
GitHub reports private contributions it will not attribute to a repository
(commits, PRs, issues and reviews in private repos) on a separate line, and
they are not in the totals. A GitLab project you can no longer read is
skipped and counted on a separate line.

Run `node --test test/git-stats.test.js test/git-stats.cli.test.js` to verify.
