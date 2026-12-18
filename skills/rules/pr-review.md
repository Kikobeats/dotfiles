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

## CodeRabbit: one review per round

CodeRabbit does not re-review on every push (incremental review is off for
the org), and its reviews are rate limited per PR author. Work in rounds:

- MUST: Address every open CodeRabbit finding of the current round (fix, or
  reply with the reason and resolve) before asking for another review.
- MUST: Push the round's fixes, then post one PR comment
  `@coderabbitai review`. Once per round, never once per fix.
- NEVER: Ask for a review while findings from the last one are still open,
  or post the trigger again while its review is pending. A review of
  half-finished work spends the quota on findings you were already fixing.
- MUST: When CodeRabbit says the limit is reached, do not trust the
  countdown in that notice: it resets on every refused trigger. Post
  `@coderabbitai reviews remaining?` (it costs no review), wait the time
  its reply names, then post the trigger once. Never retry on the notice's
  countdown alone.
- MUST: The quota is per PR author across every PR. Before asking on one
  PR, check whether another PR of the same author just spent it.

## Review

When asked to review a pull request, a set of changes, or "this PR", use the
`review-angles` skill.
