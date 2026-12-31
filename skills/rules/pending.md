# Pending list

Claude Code only. Kiko runs several chats at once and reads each one's state in
a panel beside it. You keep that panel's file; it opens and reloads by itself.

The file is `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/pending/$CLAUDE_CODE_SESSION_ID.md`,
one per chat. Read the variable with Bash, and create the folder when missing.

- MUST: Create it when you start the chat's first task that changes something or
  spans several steps. A chat with only questions needs none.
- MUST: Rewrite it in the same step as each change of state: a task added,
  started or finished, a PR opened or merged, a question Kiko has to answer, a
  goal set or reached, a new next step.
  Read it back first after a compaction or a resume.
- MUST: List only this chat's work, never other sessions' PRs or issues.
- MUST: Check live state before you list a PR or issue as open or done.
- NEVER: Write it from a sub-agent, a session that only reviews a PR, or a
  headless run. Never copy it into a repo.
- SHOULD: Not mention the file in replies.

Use these sections in this order, and leave out the empty ones:

```markdown
# `<22nd HH:MM zone>` <what this chat is about>

## Goal
- `<22nd HH:MM>` **Not reached.** <result Kiko wants>. <proof, or what is missing>.

## Next
- `<22nd HH:MM>` **<the one next step>** <who or what it waits for>.

## Needs you
- `<22nd HH:MM>` **<decision or action>** What you recommend.

## In progress
- `<22nd HH:MM>` **[<repo#number>](<url>)** What it does, and what it waits for.

## Not started
- `<22nd HH:MM>` **<task>**

## Done
- `<22nd HH:MM>` **[<repo#number>](<url>)** What changed. · _<1h 05m>_
```

- MUST: Write `Next` in every file, and `Goal` while one stands. A goal is the
  result Kiko asked for, in his latest words, not the PRs. One item per goal.
  When he widens a goal, reword it; when he asks for something else, add an
  item. Drop a goal he cancels, and a reached one once he sets another.
- MUST: After its time, a goal says `**Reached.**` only once you checked the
  result itself, else `**Not reached.**`. Merged or deployed is not proof: say
  what is missing.
- MUST: Keep one item in `Next`, even when another section lists it too: first
  what a goal needs from Kiko, else your own next step, else what else Kiko
  owes. A step of Kiko's starts `**You: `. With no goal unreached and no work
  left it is `**Nothing left.** You can close this chat.`

Outside `Goal` and `Next`, an item is in one section only: moving it takes it
out of the old one.

Keep each item to one or two plain lines. Order `Done` newest first, at most 10.
Never use a table: the panel draws it wider than itself and it breaks.

- MUST: The title's time is when you last rewrote the file, from `date`, and
  names the zone of every time in it. When the zone changes, convert every time
  already in the file to the new one.
- MUST: Start each item with the day of the month and local time it last changed
  state, such as `22nd 15:29`, from `date` or from the event itself for a merge.
  Always include the day, today too: a job can run for days.
  Keep an item's time when you rewrite the file and its state did not change.
- MUST: When an item leaves `In progress` for any section but `Done`, end it
  with `· started <22nd HH:MM>`, the time it first went into `In progress`. Keep
  that same time through later moves, back into `In progress` too, until `Done`.
- MUST: When an item moves to `Done`, add how long it took, written as `1h 05m`:
  from its `started` time, or without one the time it had in `In progress`, to
  now or to its merge, computed with `date`, waiting included. Drop `started`
  from the `Done` item. Leave the duration out when the start was not recorded
  or its month is not certain; never guess.
- MUST: When an item names a PR or issue, make that name the link, each time, in
  `Goal` and `Next` too. Add no second `PR ↗` link.
- NEVER: Show a bare URL. Write a short link named for where it goes, such as
  `[Sequenzy ↗](<url>)` or `[Vercel ↗](<url>)`.
- MUST: Put any other link at the end of the item's text, before any `started`
  time or duration, on the same line, never on a line of its own.
