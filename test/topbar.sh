#!/usr/bin/env bash
set -euo pipefail

topbar="$(cd "$(dirname "$0")/../bin" && pwd)/topbar"
sandbox="$(mktemp -d)"
trap 'rm -rf "$sandbox"' EXIT

printf '#!/bin/sh\necho "$@"\n' > "$sandbox/killall"
chmod +x "$sandbox/killall"

actual="$(PATH="$sandbox:$PATH" "$topbar")"
expected="MenuBarAgent SystemUIServer ControlCenter"

if [ "$actual" = "$expected" ]; then
  echo "ok - topbar restarts every menu bar process"
else
  echo "not ok - topbar restarts every menu bar process (expected '$expected', got '$actual')"
  exit 1
fi
