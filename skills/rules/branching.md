# Branching — branches, not worktrees

This is the "Branching" section the base CLAUDE.md refers to. The installer
removes the upstream one, which sets up a worktree per session.

Never create a git worktree and never call `EnterWorktree`. Work in the
checkout you were started in. The one exception is a sub-agent that writes in
parallel with another (every variant tournament, any fan-out with overlapping
files): launch it with `isolation: "worktree"`, which the harness creates and
removes.

That worktree starts from `HEAD`, so it sees only what is committed. Before
launching, commit the task's work so far on your branch. Tell each writer to
commit its result on its worktree branch. The harness returns that branch;
bring the chosen variant back with `git merge` or `git cherry-pick` from your
checkout, then delete the losing variants' branches.

## Setup — once per task, before the first write

```bash
SLUG=fix-login                                                    # <- the task, kebab-case

git fetch -q origin 2>/dev/null
git remote set-head -a origin >/dev/null 2>&1
BASE=$(git symbolic-ref -q --short refs/remotes/origin/HEAD)
for c in origin/main origin/master main master; do
  [ -n "$BASE" ] && break
  git rev-parse -q --verify "$c" >/dev/null && BASE=$c
done
[ -n "$BASE" ] || { echo "STOP: cannot find a base branch"; exit 1; }

OWNER=$(git config claude.branchPrefix)
[ -n "$OWNER" ] || OWNER=$(gh api user --jq .login 2>/dev/null)
[ -n "$OWNER" ] || OWNER=$(git config user.email | cut -d@ -f1)

PREVIOUS=$(git branch --show-current)
TRACKING=$(git config "branch.$PREVIOUS.remote" 2>/dev/null)/$(git config "branch.$PREVIOUS.merge" 2>/dev/null)
git switch --no-track -c "$OWNER/$SLUG" "$BASE" || exit 1

if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "${BASE#origin/}" ] \
  && [ "$(git rev-parse --git-dir)" != "$(git rev-parse --git-common-dir)" ] \
  && { [ "$TRACKING" = / ] || [ "$TRACKING" = "${BASE%%/*}/refs/heads/${BASE#*/}" ]; } \
  && git merge-base --is-ancestor "$PREVIOUS" "$BASE"; then
  git branch -q -d "$PREVIOUS"
fi
```

Orca opens each task in its own worktree on a branch named after the
workspace. That worktree is the isolation; the task branch replaces Orca's
name with `$OWNER/$SLUG`. The `if` deletes the branch you came from only
when Orca made it and nothing uses it: you are in a linked worktree, the
branch tracks nothing or only `$BASE`, and it has no commit that `$BASE`
lacks. Anything else stays.

Uncommitted changes that are not yours travel with `git switch -c`. Leave them
alone: never stage, commit, stash, or discard them. Stage only the files you
changed, by path, never `git add -A` or `git add .`.

The triage block's Branch line reports the branch name and the checkout path.

## Shipping

Same as the base CLAUDE.md: rebase on `$BASE`, push the branch, open a PR with
`gh pr create`, let a human merge it. After the first push, update the branch
with `git push --force-with-lease --force-if-includes`, the one carve-out from
the force-push ban in "Safety", and only on your own branch. Both flags are
needed: the fetch before the rebase moves the ref `--force-with-lease`
compares against, so alone it overwrites a teammate's commit, and
`--force-if-includes` is the one that refuses. Never push to the default
branch, never merge your own PR unless Kiko says so. `git config claude.mode
solo` does not change this: solo only means no worktree here, it never means
no PR.

After the PR is open, stay on its branch. Kiko often has a dev server running
on this checkout, and switching away hides the work from it. The next task
does not stack on this one: setup branches from `$BASE`, never from `HEAD`.
A task that only reads runs no setup, so it still sees this branch: answer
questions about the default branch from `$BASE` without switching
(`git show "$BASE":path`, `git grep pattern "$BASE"`), and name the branch you
read.
