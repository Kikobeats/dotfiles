# Orca

## Sessions you start to orchestrate

Every agent session you start through the `orca` CLI to hand off or coordinate
work (`orca worktree create --agent …`, `orca agent launch …`) gets its tab
title prefixed with `orch:`, so the person can tell at a glance which tabs an
agent spawned and is coordinating.

- MUST: Rename the tab right after the launch returns. Neither command takes a
  title, so run
  `orca terminal rename --terminal <handle> --title "orch: <short task name>"`
  with the `handle` from the launch's `--json` output.
- MUST: Check that the rename answers `"ok": true`. `orca terminal list` and
  `orca terminal show` print the running program's own title, not the tab's,
  so they cannot confirm it.
- MUST: Keep the name short and about the task (`orch: Remote MCP route`), not
  the repo or branch, which the tab already shows.
- MUST: Message an orchestrated session with `orca orchestration send`, never
  by typing into its terminal.
