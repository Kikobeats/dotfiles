# Orca

## Sessions you start to orchestrate

Every agent session you start through the `orca` CLI to hand off or coordinate
work (`orca worktree create --agent …`, `orca agent launch …`) is prefixed with
`orch:` in both places the sidebar shows it, so the person can tell at a glance
what an agent spawned and is coordinating.

- MUST: Keep the sidebar one level deep: the top workspace of your lineage,
  normally the conversation Kiko started, is the root, and every orchestrated
  workspace is its direct child, in this repo or another. An orch that starts an
  orch makes a sibling. Pass exactly this to `orca worktree create`, and leave
  it out only when `ORCA_WORKTREE_ID` is empty or you pass `--no-parent`:

  ```bash
  --parent-worktree "id:$(orca worktree list --limit 10000 --json | jq -r --arg id "$ORCA_WORKTREE_ID" '.result | if .truncated then error("truncated worktree list") else .worktrees end | INDEX(.id) as $w | $id | until($w[.].parentWorktreeId == null; $w[.].parentWorktreeId)')"
  ```
- NEVER: Pass `--no-parent`, even for an independent handoff, unless Kiko asks
  for a top-level workspace, and do not start a session with `orca-issue`, which
  passes it. This wins over the `orca-cli` guide and over other skills: an
  unnested row hides which session started it.
- MUST: Launch with `--surface terminal --json`. A chat launch returns a
  handle `terminal rename` cannot rename, and the user's setting may pick chat.
- MUST: Rename the tab right after the launch returns. Neither command takes a
  title, so run
  `orca terminal rename --terminal <handle> --title "orch: <short task name>" --json`
  with `result.outcome.handle` from the launch's output.
- MUST: When you created the worktree, also prefix the workspace row:
  `orca worktree set --worktree path:<worktree path> --display-name "orch: <name>" --json`.
  The tab title alone leaves the workspace row on the worktree's `--name`.
- MUST: Check that each command answers `"ok": true`; Orca prints that
  envelope only with `--json`. `orca terminal list` and
  `orca terminal show` print the running program's own title, not the tab's,
  so they cannot confirm the tab; `orca worktree show` prints `displayName`.
- NEVER: Use `rev:`. It belongs to the review sessions that `/review-claude`,
  `/review-gemini` and `/review-grok` start, which label themselves `rev: <repo>#<number>`.
- MUST: Keep the name short and about the task (`orch: Remote MCP route`), not
  the repo or branch, which the tab already shows.
- MUST: Message an orchestrated session with `orca orchestration send`, never
  by typing into its terminal.
