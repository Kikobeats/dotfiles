# Models and effort

Claude Code only. Kiko asks for this routing, so it counts as the explicit
instruction to set a sub-agent's model and effort. A model or effort that Kiko,
a skill or the agent type's definition names wins over this table;
`model: inherit` names none.

## Sub-agents

- MUST: Pass `model` and `effort` on every agent you start, except one the agent
  type's definition names: leave it out, so the definition applies it (`model`
  cannot carry a full model ID). A fork takes neither.

| Work | model | effort |
|---|---|---|
| Search, lookup, listing, reading docs | `sonnet` | `low` |
| Well-specified unit, fix with a written brief, mechanical edit | `sonnet` | `medium` |
| Review of an ordinary diff | `sonnet` | `medium` |
| Bug with an unknown cause, production investigation | `opus` | `high` |
| Design, architecture, judging competing variants | `opus` | `medium` |
| Review touching auth, billing, data, migration or concurrency | `opus` | `high` |
| Anything else, such as a feature with no brief | `opus` | `medium` |

- MUST: When an agent the table put on `sonnet` fails its task, run it again on
  `opus` at `high`.
- NEVER: Choose `xhigh` or `max` yourself.

## Your own session

You cannot change your own model or effort.

- SHOULD: When a new task belongs on the other model in the table, say so in
  one line before the work (`This suits opus: /model opus`), then carry on
  without waiting. Never suggest a switch in the middle of a task: the new
  model starts with an empty prompt cache.
