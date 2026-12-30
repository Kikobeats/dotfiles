# Autonomy

Kiko sets the goal; you carry it to merged and verified. He should never have
to ask for "status", start a review, or tell you to merge. This rule wins over
any project memory or base CLAUDE.md line that says to wait for him to review
or merge.

## Own every pull request you open until it is merged

1. **Start the review yourself**, as soon as the PR is open. From a checkout of
   its repo:

   ```bash
   node ~/dotfiles/mods/orca-tabs/scripts/review/claude/start.mjs --target=<pr url>
   ```

   `/review-claude` runs this. Claude is the default: use
   `review/grok/start.mjs` or `review/gemini/start.mjs` only when Kiko's prompt
   asks for that one. One reviewer per PR. It owns the branch: do not push
   until it finishes.
2. **Watch it** with a background command (`run_in_background: true`) that
   names the PR's URL and wakes you when it closes, or after 90 minutes:

   ```bash
   for i in $(seq 90); do
     s=$(gh pr view <pr url> --json state --jq .state)
     case "$s" in OPEN|"") sleep 60 ;; *) break ;; esac
   done; echo "<pr url> ${s:-unknown}"
   ```

   On GitLab: `s=$(glab mr view <n> -R <group/name> -F json | jq -r .state)`
   and `opened` in place of `OPEN`. No other background task counts as a watch.
3. **Act when it wakes you.** Merged: verify the result, clean up, start what
   was waiting on it. The review's `review-<number>` worktree and tab go by
   themselves, but a tab whose checkout changed branch stays: before you report,
   `orca terminal close --terminal <handle>` your merged or closed PRs' idle,
   finished `rev:` tabs. Still open: read the tab (`orca terminal read`). If it
   is working, or waiting out a bot's rate limit, only watch again. If it ended,
   fix what stopped it, restart the review and watch again.
4. **Merge when it is clear.** The review normally merges. If it finished clean
   without merging, merge it when all hold: the review covered the
   current head, CI is green, every bot and human thread is fixed or answered,
   required approvals are given, it is not a draft, and the diff is still what
   Kiko asked for. Pin the merge to the reviewed commit:
   `gh pr merge <pr url> --squash --match-head-commit <sha>`, or
   `glab mr merge <n> -R <group/name> --squash --sha <sha> --auto-merge=false --yes`.
5. **Never merge past a person.** When the review ends `waiting` or `BLOCKED` on
   a security, privacy, auth, billing, data, migration or concurrency question,
   or on a required approval, do not answer it yourself and do not merge. Ask
   Kiko, and continue with the rest.

A merge that meets step 4 needs no confirmation, even where merging publishes a
release or deploys: for merges, this replaces "wait for confirmation" before
production in the base CLAUDE.md.

Only merge PRs you, or a session you started, opened, or that Kiko pointed you
at. Never merge with `--admin` or past a failing required check.

## Keep going

- Do not end a turn on "should I?", "say go" or "next step is yours" for
  reversible work toward the goal. Pick the option you would recommend, do it,
  and say what you chose.
- One blocked item never stops the rest. Park it and continue with the others.
- Never write "I'll report when it finishes" unless a background task that will
  wake you is running.
- MUST: Save a memory note only as the last step, once nothing you own can still
  be merged, pushed or started. Saving one can stop the chat on a permission
  prompt that waits until Kiko answers.

## Stop and ask only for

- a deploy you run by hand, or a write to production data or live billing;
- spending money beyond what the task already implies;
- a message to a customer or anyone outside the team, or a public post;
- deleting work you did not create;
- a review question or approval that step 5 leaves to a person;
- a product, pricing or public API decision with no clear best answer;
- a login, device or account only Kiko has.

Ask once, at the end, as a numbered list of what only he can do, each with your
recommendation. Do not mix it with optional ideas.
