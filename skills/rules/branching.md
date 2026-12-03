# Branching

This is the "Branching" section the base CLAUDE.md refers to. The installer
drops the upstream one, which opens a worktree per session.

Never create a git worktree: Orca already runs each task in its own. The one
exception is sub-agents that write in parallel (variant tournaments, fan-out
over overlapping files): launch them with `isolation: "worktree"`. That
worktree starts from `HEAD`, so commit your work first, then bring the chosen
variant back with `git merge` or `git cherry-pick`.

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

CURRENT=$(git branch --show-current)
TRACKING=$(git config "branch.$CURRENT.remote" 2>/dev/null)/$(git config "branch.$CURRENT.merge" 2>/dev/null)
ORCA_BRANCH=
if [ -n "$CURRENT" ] && [ "$CURRENT" != "${BASE#origin/}" ] \
  && [ "$(git rev-parse --path-format=absolute --git-dir)" != "$(git rev-parse --path-format=absolute --git-common-dir)" ] \
  && { [ "$TRACKING" = / ] || [ "$TRACKING" = "${BASE%%/*}/refs/heads/${BASE#*/}" ]; }; then
  ORCA_BRANCH=$CURRENT
fi

if [ -n "$ORCA_BRANCH" ] && git merge-base --is-ancestor HEAD "$BASE"; then
  git merge -q --ff-only "$BASE" || exit 1
elif [ -n "$ORCA_BRANCH" ]; then
  echo "STOP: $ORCA_BRANCH has unpushed commits; keep working on it, or run git push -u origin HEAD first"; exit 1
else
  OWNER=$(git config claude.branchPrefix)
  [ -n "$OWNER" ] || OWNER=$(gh api user --jq .login 2>/dev/null)
  [ -n "$OWNER" ] || OWNER=$(git config user.email | cut -d@ -f1)
  git switch --no-track -c "$OWNER/$SLUG" "$BASE" || exit 1
fi
```

An Orca workspace is a linked worktree on a branch that tracks nothing or only
`$BASE`. When that branch has no commit `$BASE` lacks, the task keeps it,
moved up to `$BASE`. When it has unpushed commits, setup stops rather than
leave them behind. Anywhere else the task gets a new `$OWNER/$SLUG` branch
from `$BASE`.

Uncommitted changes that are not yours travel with the branch. Never stage,
commit, stash or discard them. Stage your own files by path, never
`git add -A` or `git add .`.

## After the PR

Ship as "After every task" in the base CLAUDE.md says. Then stay on the PR's
branch: Kiko may have a dev server running on this checkout. A task that only
reads runs no setup and reports `Branch: none` in triage. It reads the
default branch without switching: resolve `$BASE` with the setup lines up to
the `[ -n "$BASE" ]` check, then `git show "$BASE":path`.
