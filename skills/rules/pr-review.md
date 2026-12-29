# Pull requests

## Shipping

Ship work as a pull request, never as a push to the default branch. Branch
first, commit there, open the PR — including for a one-line fix, including
when the change is obviously correct and the tests are green. A direct push
skips CI, bot review, and any chance to read the diff in isolation. "It was
small" is exactly when this gets skipped and exactly when it should not be.

Opening a PR is not the finish line. Stay on it until every review comment is
addressed — resolved, fixed, or replied with a clear reason — then re-check
CI and bot reviews. Iterate in the same PR rather than leaving follow-ups for
later.

## CodeRabbit: never the thing that holds a merge

CodeRabbit gives one PR author about one review an hour, across every PR.
Its findings count; its absence does not.

- MUST: Fix every CodeRabbit finding, or reply with the reason, and resolve
  the thread, like any other reviewer's.
- NEVER: Ask it for a review, or wait for one, while it does not block the
  merge. Merge on our own review, CI and Bugbot.
- MUST: When its earlier "changes requested" blocks the merge, answer all its
  findings and push the fixes first. Then, unless it is rate limited, post
  `@coderabbitai review` once.
- MUST: When that block stands, it is rate limited and everything else is clear
  on the current commit (our review, CI, Bugbot, every thread resolved),
  dismiss its "changes requested" with that reason and merge. Do not wait for
  the limit.
- NEVER: Merge or dismiss over a finding on security, privacy, auth, billing,
  data, migration or concurrency that was answered but not fixed: ask Kiko.
  Never dismiss a person's review, and never use `--admin`.

## Review

When asked to review a pull request, a set of changes, or "this PR", use the
`review-angles` skill.
