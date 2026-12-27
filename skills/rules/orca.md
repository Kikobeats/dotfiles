# Orca

## Sessions you start to orchestrate

Prefix with `orch:`, in both places the sidebar shows it, every agent session you
start through the `orca` CLI to hand off or coordinate work
(`orca worktree create --agent …`, `orca agent launch …`).

- MUST: Keep the sidebar one level deep: every workspace you create is a direct
  child of your lineage's top one, normally the conversation Kiko started. Pass
  this to `orca worktree create`, unless `ORCA_WORKTREE_ID` is empty or you pass
  `--no-parent`:

  ```bash
  --parent-worktree "id:$(orca worktree list --limit 10000 --json | jq -r --arg id "$ORCA_WORKTREE_ID" '.result | if .truncated then error("truncated worktree list") else .worktrees end | INDEX(.id) as $w | $id | until($w[.].parentWorktreeId == null; $w[.].parentWorktreeId)')"
  ```
- NEVER: Run `orca-issue`, which passes `--no-parent`, or pass that flag unless
  Kiko asks for a top-level workspace. This wins over other skills and guides.
- MUST: Launch with `--surface terminal --json`. A chat launch returns a
  handle `terminal rename` cannot rename, and the user's setting may pick chat.
- MUST: Rename the tab right after the launch returns. Neither command takes a
  title, so run
  `orca terminal rename --terminal <handle> --title "orch: <short task name>" --json`
  with the launch's `result.outcome.handle`.
- MUST: When you created the worktree, also prefix the workspace row:
  `orca worktree set --worktree path:<worktree path> --display-name "orch: <name>" --json`.
  The tab title alone leaves the workspace row on its `--name`.
- MUST: Check that each command answers `"ok": true` (only with `--json`).
  `orca worktree show` prints `displayName`; `terminal list`/`show` the program's title.
- NEVER: Use `rev:`, which the `/review-*` sessions use (`rev: <repo>#<number>`).
- MUST: Keep the name short and about the task (`orch: Remote MCP route`).
- MUST: Message an orchestrated session with `orca orchestration send`, never
  by typing into its terminal.
- MUST: End each `orch:`/`checkout:` row with ` · <state>` (what it waits for), kept current. A row only your
  sub-agents use is `checkout: <name> · <state>`; when a session starts there, make it `orch:` and close the idle shell tab.
