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

## Loop review cleanup

`loop-review` keeps one worktree per pull request under
`~/.cache/loop-review/<host>/<repo>/<number>`, on a `loop-review/<number>`
branch, so the next run on that pull request reuses it. Once the pull request
is merged, the tree is dead weight:

```bash
loop-review-prune --dry-run   # list what would go
loop-review-prune             # remove merged trees and their branches
loop-review-prune --closed    # also remove pull requests closed without merging
```

It asks `gh` (GitHub) or `glab` (GitLab) for each pull request's state. A tree
with uncommitted changes, with commits that are neither in the pull request
nor on any remote branch, or switched off its `loop-review/<number>` branch is
kept and reported. Commits already pushed to some remote branch do not keep
the tree, since removing it loses nothing. Cached
clones (`_clone`) are kept for the next review. Run
`./test/loop-review-prune.sh` to verify.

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

`/review-claude`, `/review-grok`, `/fork-tab`, `/open-pr` and `/autopilot` are linked, not installed, and have no prefix. `/autopilot`
comes from `~/.cursor/skills-cursor`, and `loop-review` uses it, so keep that folder.
The install skips `/autopilot` when the folder is missing, as on a new Mac without
Cursor.

Run `./sync.sh` and open a new shell before the first install, because the
`caveman` fish function depends on these paths and names. Restart Claude
Code, Codex and grok after each install.

`npx skills add` on its own brings back names without a prefix. Claude Code lists a
skill once, so that name can hide the prefixed one. grok and Codex list the new skill
without its prefix. Run `node skills/index.mjs` again to fix them all, and
`cd skills && node --test skill-groups.test.mjs` to verify.

## Review command

`/review-claude` and `/review-grok` in Claude Code start `/microlink-loop-review`
in a `claude` or `grok` tab in Orca, the way it is typed by hand, and switch to
that tab:

```
/review-claude                  # the pull request of this branch, reviewed by Claude
/review-grok 2097               # a pull request of this repo by number, reviewed by grok
/review-claude <pr url>         # a pull request by URL, also of another repo open in Orca
```

`skills/review/review.mjs` does the work and the model only repeats its one
line of output. Each command is a folder in `skills/review` (`claude`, `grok`)
whose `start.mjs` calls it with that agent. The model writes the argument to a
file and passes its path with `--target-file`. `skills/review/target-file.mjs`
reads that file and deletes it. `/open-pr` uses the same reader. The argument
never goes through a shell, so `?` and `&` in a URL arrive as typed. It reads the pull request with `gh` or `glab`.

Each pull request is reviewed in a checkout on its own branch, so reviews of
several pull requests run side by side without sharing a working tree. That is
the current checkout when it is on that branch, else a checkout open in Orca on
that branch (found by its `origin`, or as a worktree of the same repository,
which covers a fork clone whose pull request repo is another remote). When neither exists, it fetches the branch from the remote that is
the pull request's repo (a force push included), moves a local copy that is
behind it up to it, and creates an Orca worktree `review-<number>` on it, from
the repo's main checkout, linked to the pull request and tracking that remote.
A local copy with commits the remote lacks (unpushed work, or a copy from
before a force push), a branch checked out in a worktree that is not open in
Orca, or a pull request whose repository is none of the checkout's remotes (a
renamed repo, or `GH_REPO` pointing elsewhere), stops it before anything is
fetched or created. If Orca still puts the new worktree
on another branch name, that worktree is removed again, and its branch only if
Orca made it.

A fork's pull request has no branch of this repo, so it is reviewed where it
was before: the current checkout, or for a URL of another repo, the main
checkout open in Orca, else any of them.

It stops with one line saying why when it cannot read the pull request or reach
Orca, the pull request is not open, no checkout of its repo is open in Orca, or
it cannot give the branch a worktree.
`node skills/index.mjs` links them into `~/.claude/skills/review-claude` and
`~/.claude/skills/review-grok`, and removes the old `~/.claude/skills/review` link. Run `cd skills &&
node --test hooks.test.mjs linked-skills.test.mjs review/lib.test.mjs review/review.test.mjs review/target-file.test.mjs` to verify.

## Open pull request command

`/open-pr` opens a pull request in the browser:

```
/open-pr                        # the pull request of this branch
/open-pr 2097                   # a pull request by number, in the repo gh or glab picks
/open-pr <pr url>               # a pull request by URL, from any folder
```

A URL opens as given, without calling `gh` or `glab`. It must be `https` and end
in `/pull/<n>` or `/-/merge_requests/<n>`, on any host. Without a URL, it reads
the pull request with `gh` (`github.com` origin) or `glab` (`gitlab.com` origin)
and opens the URL they give, whatever the pull request's state. A number is
not pinned to origin: `gh pr view 2097` and `glab mr view 2097` pick the
repository. In a fork with an `upstream` remote, both pick upstream, where a
fork's pull requests live, unless another repository is named: `GH_REPO` or
`gh repo set-default` on GitHub, `GITLAB_REPO` on GitLab. Any other argument
is refused before it reaches the browser. It stops with one line saying why when
it is outside a git checkout with an origin, the origin is on another host, or
the branch has no pull request.

The model writes the argument to a file and passes its path to
`skills/open-pr/start.mjs`, which deletes the file after reading it. The
argument never goes through a shell, so `?` and `&` in a URL reach the browser
as typed. `skills/open-pr/open-pr.mjs` does the work and the model only repeats
its one line of output. `node skills/index.mjs` links it into `~/.claude/skills/open-pr`.
Run `cd skills && node --test open-pr/open-pr.test.mjs`
to verify.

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
