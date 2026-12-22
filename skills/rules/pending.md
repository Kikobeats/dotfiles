# Pending list

Claude Code only. Kiko runs several chats at once and reads each one's state in
a panel beside it. You keep that panel's file; it opens and reloads by itself.

The file is `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/pending/$CLAUDE_CODE_SESSION_ID.md`,
one per chat. Read the variable with Bash, and create the folder when missing.

- MUST: Create it when you start the chat's first task that changes something or
  spans several steps. A chat with only questions needs none.
- MUST: Rewrite it in the same step as each change of state: a task added,
  started or finished, a PR opened or merged, a question Kiko has to answer.
  Read it back first after a compaction or a resume.
- MUST: List only this chat's work, never other sessions' PRs or issues.
- MUST: Check live state before you list a PR or issue as open or done.
- NEVER: Write it from a sub-agent, a session that only reviews a PR, or a
  headless run. Never copy it into a repo.
- SHOULD: Not mention the file in replies.

Use these sections in this order, and leave out the empty ones:

```markdown
# <what this chat is about>

Updated <HH:MM zone, from `date`>

## Needs you
- <HH:MM> **<decision or action>** What you recommend.

## In progress
- <HH:MM> **[<repo#number>](<url>)** What it does, and what it waits for.

## Not started
- <HH:MM> **<task>**

## Done
| Time | Took | What |
|---|---|---|
| <HH:MM> | <1h 05m> | **[<repo#number>](<url>)** What changed. |
```

Keep each item to one or two plain lines. Order `Done` newest first, at most 10.
`Done` is a table so it can be scanned; the other sections stay lists.

- MUST: Start each item with the local time it last changed state, from `date`,
  or from the event itself for a merge (`21 Dec 02:43` when it was not today).
  Keep an item's time when you rewrite the file and its state did not change.
- MUST: When an item moves to `Done`, add how long it took: from the time it had
  in `In progress` to now or to its merge, computed with `date`, waiting
  included. Leave its `Took` cell empty when the start was not recorded; never guess.
- MUST: When an item names a PR or issue, make that name the link. Add no
  second `PR ↗` link.
- NEVER: Show a bare URL. Write a short link named for where it goes, such as
  `[Sequenzy ↗](<url>)` or `[Vercel ↗](<url>)`.
- MUST: Put the link at the end of the item's text, on the same line, never on
  a line of its own.
