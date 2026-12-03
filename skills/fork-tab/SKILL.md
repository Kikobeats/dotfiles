---
name: fork-tab
description: Fork this Claude Code conversation into a new Orca terminal tab, keeping the full history, optionally with a first prompt.
argument-hint: "[first prompt]"
disable-model-invocation: true
allowed-tools: Bash(node:*)
---

!`node "$HOME/.claude/skills/fork-tab/start.mjs" "${CLAUDE_SESSION_ID}" "$ARGUMENTS" 2>&1 || true`

Reply with the line above exactly as printed, and nothing else. Do not run any tool.
