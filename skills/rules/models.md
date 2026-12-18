# Models and effort

Claude Code only. Kiko asks for this routing, so it counts as the explicit
instruction to set a sub-agent's model and effort. A model or effort that Kiko
or a skill names for a task wins over this table.

## Sub-agents

- MUST: Pass `model` and `effort` on every agent you start. A fork takes
  neither.

| Work | model | effort |
|---|---|---|
| Search, lookup, listing, reading docs | `sonnet` | `low` |
| Well-specified unit, fix with a written brief, mechanical edit | `sonnet` | `medium` |
| Review of an ordinary diff | `sonnet` | `medium` |
| Bug with an unknown cause, production investigation | `opus` | `high` |
| Design, architecture, judging competing variants | `opus` | `medium` |
| Review touching auth, billing, data, migration or concurrency | `opus` | `high` |

- MUST: When a `sonnet` agent fails its task, run it again on `opus` rather
  than a second time on `sonnet`.
- NEVER: Use `xhigh` or `max` unless Kiko asks.

## Your own session

You cannot change your own model or effort.

- SHOULD: When a new task belongs on the other model in the table, say so in
  one line before the work (`This suits opus: /model opus`), then carry on
  without waiting. Never suggest a switch in the middle of a task: the new
  model starts with an empty prompt cache.
