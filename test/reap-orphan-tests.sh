#!/usr/bin/env bash
set -euo pipefail

reap="$(cd "$(dirname "$0")/../bin" && pwd)/reap-orphan-tests"
sandbox="$(cd "$(mktemp -d)" && pwd -P)"
export REAP_ORPHAN_TESTS_SCOPE="$sandbox/"
export REAP_ORPHAN_TESTS_LOG="$sandbox/reap.log"
export REAP_ORPHAN_TESTS_SCRATCH_ROOT="$sandbox/scratch"

sleepers=""

cleanup() {
  kill -9 $sleepers 2>/dev/null || true
  pkill -9 -f "$sandbox/" 2>/dev/null || true
  rm -rf "$sandbox"
}
trap cleanup EXIT

failures=0

check() {
  local description="$1"
  shift
  if "$@"; then
    echo "ok - $description"
  else
    echo "not ok - $description"
    failures=$((failures + 1))
  fi
}

alive() { kill -0 "$1" 2>/dev/null; }

dead() {
  local tries=0
  while alive "$1" && [ "$tries" -lt 20 ]; do sleep 0.1; tries=$((tries + 1)); done
  ! alive "$1"
}
parent_of() { ps -o ppid= -p "$1" | tr -d ' '; }
output_has() { grep -qF -- "$1" "$sandbox/output"; }
log_has() { grep -qF -- "$1" "$REAP_ORPHAN_TESTS_LOG"; }

idle_script() {
  mkdir -p "$(dirname "$1")"
  echo 'setInterval(() => {}, 1000)' >"$1"
}

orphan() {
  local pidfile="$sandbox/pid.$RANDOM"
  ( "$@" >/dev/null 2>&1 & echo $! >"$pidfile" )
  local pid
  pid="$(cat "$pidfile")"
  local waited=0
  while [ "$(parent_of "$pid")" != 1 ] && [ "$waited" -lt 20 ]; do sleep 0.1; waited=$((waited + 1)); done
  echo "$pid"
}

node_test_worker_of() {
  ps -axo pid=,ppid=,command= | awk -v runner="$1" '$2 == runner && /--test-isolation=process/ {print $1}'
}

hanging_test="$sandbox/hang.test.mjs"
cat >"$hanging_test" <<'EOF'
import test from 'node:test'
test('hang', () => { for (;;) {} })
EOF
node --test "$hanging_test" >/dev/null 2>&1 &
runner=$!
worker=""
for _ in $(seq 1 50); do
  worker="$(node_test_worker_of "$runner")"
  [ -n "$worker" ] && break
  sleep 0.1
done
kill -9 "$runner"
wait "$runner" 2>/dev/null || true
for _ in $(seq 1 20); do [ "$(parent_of "$worker")" = 1 ] && break; sleep 0.1; done
check "killing a node --test runner orphans its worker (the bug this guards)" [ "$(parent_of "$worker")" = 1 ]

idle_script "$sandbox/node_modules/ava/lib/worker/base.js"
ava_worker="$(orphan node "$sandbox/node_modules/ava/lib/worker/base.js")"

idle_script "$sandbox/node_modules/jest-worker/build/workers/processChild.js"
jest_worker="$(orphan node "$sandbox/node_modules/jest-worker/build/workers/processChild.js")"

idle_script "$sandbox/jest30/node_modules/jest-worker/build/processChild.js"
jest30_worker="$(orphan node --max-old-space-size=4096 "$sandbox/jest30/node_modules/jest-worker/build/processChild.js")"

idle_script "$sandbox/node_modules/tinypool/dist/entry/process.js"
vitest_worker="$(orphan node "$sandbox/node_modules/tinypool/dist/entry/process.js")"

idle_script "$sandbox/node_modules/vitest/dist/workers/forks.js"
: >"$sandbox/node_modules/vitest/suppress-warnings.cjs"
vitest4_worker="$(orphan node --conditions node --require "$sandbox/node_modules/vitest/suppress-warnings.cjs" "$sandbox/node_modules/vitest/dist/workers/forks.js")"

chrome_dir="$sandbox/.cache/puppeteer/chrome/Google Chrome for Testing.app/Contents/MacOS"
mkdir -p "$chrome_dir"
ln -s "$(command -v node)" "$chrome_dir/Google Chrome for Testing"
chrome="$(orphan "$chrome_dir/Google Chrome for Testing" -e 'setInterval(() => {}, 1000)' -- --remote-debugging-port=0)"
opened_chrome="$(orphan "$chrome_dir/Google Chrome for Testing" -e 'setInterval(() => {}, 1000)' -- --user-data-dir="$sandbox/profile")"

idle_script "$sandbox/My Projects/node_modules/ava/lib/worker/base.js"
spaced_worker="$(orphan node "$sandbox/My Projects/node_modules/ava/lib/worker/base.js")"

stubborn_script="$sandbox/stubborn/node_modules/ava/lib/worker/base.js"
mkdir -p "$(dirname "$stubborn_script")"
echo "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" >"$stubborn_script"
stubborn="$(orphan node "$stubborn_script")"

idle_script "$sandbox/daemon/server.js"
daemon="$(orphan node "$sandbox/daemon/server.js")"

idle_script "$sandbox/attached/node_modules/ava/lib/worker/base.js"
node "$sandbox/attached/node_modules/ava/lib/worker/base.js" &
attached=$!

sleep 1

check "every fixture process is running" eval 'alive "$ava_worker" && alive "$jest_worker" && alive "$jest30_worker" && alive "$vitest_worker" && alive "$vitest4_worker" && alive "$chrome" && alive "$opened_chrome" && alive "$stubborn" && alive "$daemon" && alive "$attached"'

status=0
/bin/bash "$reap" >"$sandbox/output" || status=$?
check "processes younger than 30 minutes are kept by default" eval 'alive "$worker" && alive "$ava_worker" && alive "$chrome"'
check "a run with nothing old enough exits 0" [ "$status" -eq 0 ]
check "a run with nothing old enough prints nothing" [ ! -s "$sandbox/output" ]

status=0
/bin/bash "$reap" --dry-run --older-than 0 >"$sandbox/output" || status=$?
check "a dry run exits 0" [ "$status" -eq 0 ]
check "a dry run names the orphaned node --test worker" output_has "would kill pid $worker "
check "a dry run names the orphaned ava worker" output_has "would kill pid $ava_worker "
check "a dry run leaves out a daemon" eval '! output_has "pid $daemon "'
check "a dry run leaves out a worker whose runner is alive" eval '! output_has "pid $attached "'
check "a dry run kills nothing" eval 'alive "$worker" && alive "$ava_worker" && alive "$chrome"'
check "a dry run writes no log" [ ! -e "$REAP_ORPHAN_TESTS_LOG" ]

status=0
/bin/bash "$reap" --older-than 0 >"$sandbox/output" || status=$?
check "a reaping run exits 0" [ "$status" -eq 0 ]
check "an orphaned node --test worker in a busy loop is killed" dead "$worker"
check "an orphaned ava worker is killed" dead "$ava_worker"
check "an orphaned jest worker is killed" dead "$jest_worker"
check "an orphaned jest 30 worker (build/processChild.js) is killed" dead "$jest30_worker"
check "an orphaned vitest 3 (tinypool) worker is killed" dead "$vitest_worker"
check "an orphaned vitest 4 worker started with --conditions and --require values is killed" dead "$vitest4_worker"
check "an orphaned worker whose path has a space is killed" dead "$spaced_worker"
check "an orphaned puppeteer Chrome for Testing is killed" dead "$chrome"
check "a Chrome for Testing without remote debugging (opened by hand) is kept" alive "$opened_chrome"
check "a worker that ignores SIGTERM is killed with SIGKILL" dead "$stubborn"
check "an orphaned node process that is not a test worker is kept" alive "$daemon"
check "a test worker whose runner is alive is kept" alive "$attached"
check "each kill is logged with its pid" eval 'log_has "killed pid $worker " && log_has "killed pid $chrome "'
check "each kill is printed" output_has "killed pid $ava_worker "
check "a process that exits on SIGTERM is not logged as spared" eval '! log_has "spared pid $ava_worker "'
check "the kept processes are not logged" eval '! log_has "pid $daemon " && ! log_has "pid $attached "'

kill "$attached" "$daemon" "$opened_chrome" 2>/dev/null || true
wait "$attached" 2>/dev/null || true

mkdir -p "$sandbox/fakebin"
me="$(id -u)"
cat >"$sandbox/fakebin/ps" <<EOF
#!/usr/bin/env bash
cat <<'LIST'
  $me   101     1 01-02:03:04 node $sandbox/a/node_modules/ava/lib/worker/base.js
  $me   102     1    02:03:04 node $sandbox/b/node_modules/ava/lib/worker/base.js
  $me   103     1       31:00 node $sandbox/c/node_modules/ava/lib/worker/base.js
  $me   104     1       29:59 node $sandbox/d/node_modules/ava/lib/worker/base.js
  $me   105   500 01-00:00:00 node $sandbox/e/node_modules/ava/lib/worker/base.js
  $me   106     1 01-00:00:00 node /elsewhere/node_modules/ava/lib/worker/base.js
  $me   107     1 01-00:00:00 node $sandbox/f/agent-browser/daemon.js --profile Google Chrome for Testing
  $me   108     1 01-00:00:00 /usr/bin/tail -F $sandbox/g/node_modules/tinypool/dist/entry/process.js.log
  $me   109     1 01-00:00:00 /usr/local/bin/ci-agent run node --test-isolation=process $sandbox/h.test.js
  $me   110     1 01-00:00:00 node $sandbox/i/node_modules/ava/lib/worker/baseXjs
    0   111     1 01-00:00:00 node $sandbox/j/node_modules/ava/lib/worker/base.js
  $me   112     1 01-00:00:00 /opt/homebrew/bin/node --enable-source-maps $sandbox/k/node_modules/ava/lib/worker/base.js
  $me   113     1 01-00:00:00 node $sandbox/l/server.js $sandbox/l/node_modules/ava/lib/worker/base.js
  $me   114     1 01-00:00:00 node --redirect-warnings=$sandbox/m/node_modules/ava/lib/worker/base.js $sandbox/m/server.js
  $me   115     1 01-00:00:00 node --require $sandbox/n/setup.js $sandbox/n/node_modules/ava/lib/worker/base.js
  $me   116     1 01-00:00:00 node --enable-source-maps $sandbox/o/server.js $sandbox/o/node_modules/ava/lib/worker/base.js
  $me   117     1 01-00:00:00 node --inspect $sandbox/p/app.js --test-isolation=process
  $me   118     1 01-00:00:00 node $sandbox/My Projects/node_modules/ava/lib/worker/base.js
  $me   119     1 01-00:00:00 node $sandbox/Gone Dir/node_modules/ava/lib/worker/base.js
  $me   120     1 01-00:00:00 node -e 1 $sandbox/q/node_modules/ava/lib/worker/base.js
  $me   121     1 01-00:00:00 $sandbox/My Tools/node $sandbox/r/node_modules/ava/lib/worker/base.js
  $me   122     1 01-00:00:00 node --test-isolation process $sandbox/s.test.js
  $me   123     1 01-00:00:00 node --enable-source-maps $sandbox/t/node_modules/ava/lib/worker/base.js --test-isolation=process
  $me   124     1 01-00:00:00 node --inspect-port 0 $sandbox/u/node_modules/ava/lib/worker/base.js
LIST
EOF
chmod +x "$sandbox/fakebin/ps"
mkdir -p "$sandbox/My Tools"
ln -s "$(command -v node)" "$sandbox/My Tools/node"
PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" --dry-run >"$sandbox/output"
check "an age of days-hh:mm:ss is read" output_has "would kill pid 101 after 26h03m"
check "an age of hh:mm:ss is read" output_has "would kill pid 102 after 2h03m"
check "an age of mm:ss past the threshold is reaped" output_has "would kill pid 103 after 31m"
check "an age of mm:ss under the threshold is kept" eval '! output_has "pid 104 "'
check "a process with a live parent is kept" eval '! output_has "pid 105 "'
check "a process outside the scope is kept" eval '! output_has "pid 106 "'
check "Chrome for Testing mentioned as an argument is not a browser" eval '! output_has "pid 107 "'
check "a worker path inside another program's argument is kept" eval '! output_has "pid 108 "'
check "node --test flags passed to another program are kept" eval '! output_has "pid 109 "'
check "a dot in a worker path is matched literally" eval '! output_has "pid 110 "'
check "another user's process is kept" eval '! output_has "pid 111 "'
check "a node binary by full path with flags is matched" output_has "would kill pid 112 "
check "a worker path that is not node's script is kept" eval '! output_has "pid 113 "'
check "a worker path inside an option value is not the script" eval '! output_has "pid 114 "'
check "an option with a separate value is skipped before the script" output_has "would kill pid 115 "
check "a boolean option does not swallow the script" eval '! output_has "pid 116 "'
check "--test-isolation=process after the script is a script argument" eval '! output_has "pid 117 "'
check "a worker path with a space that exists is matched" output_has "would kill pid 118 "
check "a worker path with a space that does not exist is kept" eval '! output_has "pid 119 "'
check "node -e has no script" eval '! output_has "pid 120 "'
check "a node executable path with a space that exists is matched" output_has "would kill pid 121 "
check "--test-isolation with a separate value is a node --test worker" output_has "would kill pid 122 "
check "a worker script with trailing arguments is matched" output_has "would kill pid 123 "
check "an option whose value is documented as =[host:]port skips its value" output_has "would kill pid 124 "

PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" --dry-run --older-than 030 >"$sandbox/output"
check "an age with a leading zero is decimal, not octal" eval 'output_has "pid 103 " && ! output_has "pid 104 "'
status=0
PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" --dry-run --older-than 08 >/dev/null 2>&1 || status=$?
check "an age of 08 is accepted" [ "$status" -eq 0 ]

idle_script "$sandbox/reuse/node_modules/ava/lib/worker/base.js"
reused="$(orphan node "$sandbox/reuse/node_modules/ava/lib/worker/base.js")"
cat >"$sandbox/fakebin/ps" <<EOF
#!/usr/bin/env bash
case " \$* " in
  *" -axo "*) echo "  $me $reused 1 01-00:00:00 node $sandbox/reuse/node_modules/ava/lib/worker/base.js" ;;
  *) exec /bin/ps "\$@" ;;
esac
EOF
PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" >"$sandbox/output"
check "a pid whose process is younger than when listed is not signalled" alive "$reused"
check "a pid whose process is younger than when listed is not logged" eval '! output_has "pid $reused "'
kill "$reused"

idle_script "$sandbox/nolog/node_modules/ava/lib/worker/base.js"
mkdir -p "$sandbox/nolog-stubborn/node_modules/ava/lib/worker"
echo "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)" >"$sandbox/nolog-stubborn/node_modules/ava/lib/worker/base.js"
nolog_stubborn="$(orphan node "$sandbox/nolog-stubborn/node_modules/ava/lib/worker/base.js")"
nolog_worker="$(orphan node "$sandbox/nolog/node_modules/ava/lib/worker/base.js")"
status=0
REAP_ORPHAN_TESTS_LOG=/dev/null/reap.log /bin/bash "$reap" --older-than 0 >/dev/null 2>"$sandbox/stderr" || status=$?
check "an unwritable log still escalates to SIGKILL" dead "$nolog_stubborn"
check "an unwritable log still reaps later candidates" dead "$nolog_worker"
check "an unwritable log is reported" grep -qF "cannot write /dev/null/reap.log" "$sandbox/stderr"
check "an unwritable log does not fail the run" [ "$status" -eq 0 ]

scratch="$sandbox/scratch/session/mut/core0"
sibling="$sandbox/scratch-sibling"
mkdir -p "$scratch" "$sibling"
idle_script "$scratch/node_modules/vitest/vitest.mjs"
idle_script "$scratch/node_modules/vitest/dist/workers/forks.js"

runner_in_scratch="$(cd "$scratch" && orphan node "$scratch/node_modules/vitest/vitest.mjs" run)"
shell_in_scratch="$(cd "$scratch" && orphan sleep 300)"
sleepers="$shell_in_scratch"
worker_in_scratch="$(cd "$scratch" && orphan node "$scratch/node_modules/vitest/dist/workers/forks.js")"
next_to_scratch="$(cd "$sibling" && orphan sleep 300)"
sleepers="$sleepers $next_to_scratch"
cd "$scratch"
sleep 300 &
attached_in_scratch=$!
sleepers="$sleepers $attached_in_scratch"
cd - >/dev/null
sleep 1

/bin/bash "$reap" >"$sandbox/output"
check "scratch processes younger than 2 hours are kept by default" eval 'alive "$runner_in_scratch" && alive "$shell_in_scratch"'

/bin/bash "$reap" --dry-run --scratch-older-than 0 >"$sandbox/output"
check "a dry run names an orphaned test runner in the scratch root" output_has "would kill pid $runner_in_scratch "
check "a dry run names an orphan that is not node in the scratch root" output_has "would kill pid $shell_in_scratch "
check "a dry run keeps a sibling folder that shares the root's prefix" eval '! output_has "pid $next_to_scratch "'
check "a dry run keeps a scratch process whose parent is alive" eval '! output_has "pid $attached_in_scratch "'
/bin/bash "$reap" --dry-run --older-than 0 --scratch-older-than 0 >"$sandbox/output"
check "a process that is both a test worker and in scratch is listed once" [ "$(grep -c "would kill pid $worker_in_scratch " "$sandbox/output")" -eq 1 ]
check "a dry run kills no scratch process" eval 'alive "$runner_in_scratch" && alive "$shell_in_scratch"'

PATH=/bin:/usr/bin /bin/bash "$reap" --dry-run --scratch-older-than 0 >"$sandbox/output"
check "scratch processes are found when lsof's folder is not in PATH" output_has "would kill pid $shell_in_scratch "

REAP_ORPHAN_TESTS_SCRATCH_ROOT="$sandbox/missing" /bin/bash "$reap" --scratch-older-than 0 >"$sandbox/output"
check "a missing scratch root reaps nothing" eval 'alive "$shell_in_scratch" && [ ! -s "$sandbox/output" ]'

gone_root="$sandbox/gone-root"
mkdir -p "$gone_root/session"
left_behind="$(cd "$gone_root/session" && orphan sleep 300)"
sleepers="$sleepers $left_behind"
rm -r "$gone_root"
REAP_ORPHAN_TESTS_SCRATCH_ROOT="$gone_root" /bin/bash "$reap" --dry-run --scratch-older-than 0 >"$sandbox/output"
check "a process left in a deleted scratch root is still found" output_has "would kill pid $left_behind "
REAP_ORPHAN_TESTS_SCRATCH_ROOT="$gone_root/" /bin/bash "$reap" --dry-run --scratch-older-than 0 >"$sandbox/output"
check "a trailing slash on a deleted scratch root is ignored" output_has "would kill pid $left_behind "
ln -s "$gone_root" "$sandbox/gone-absolute"
ln -s gone-root "$sandbox/gone-relative"
ln -s gone-relative "$sandbox/gone-chain"
ln -s link-cycle "$sandbox/link-cycle"
REAP_ORPHAN_TESTS_SCRATCH_ROOT="$sandbox/link-cycle" /bin/bash "$reap" --dry-run --scratch-older-than 0 >"$sandbox/output"
check "a scratch root that links to itself matches nothing" [ ! -s "$sandbox/output" ]
for spelling in scratch scratch/. ./scratch; do
  (cd "$sandbox" && REAP_ORPHAN_TESTS_SCRATCH_ROOT="$spelling" /bin/bash "$reap" --dry-run --scratch-older-than 0 >"$sandbox/output")
  check "an existing scratch root spelled $spelling is found" output_has "would kill pid $shell_in_scratch "
done
(cd "$sandbox" && CDPATH="$sandbox" REAP_ORPHAN_TESTS_SCRATCH_ROOT=scratch /bin/bash "$reap" --dry-run --scratch-older-than 0 >"$sandbox/output")
check "CDPATH does not break a relative scratch root" output_has "would kill pid $shell_in_scratch "
for link in gone-absolute gone-relative; do
  (cd "$sandbox" && REAP_ORPHAN_TESTS_SCRATCH_ROOT="$link" /bin/bash "$reap" --dry-run --scratch-older-than 0 >"$sandbox/output")
  check "a bare $link link name to a deleted scratch root is followed" output_has "would kill pid $left_behind "
done
for link in gone-absolute gone-relative gone-chain; do
  REAP_ORPHAN_TESTS_SCRATCH_ROOT="$sandbox/$link" /bin/bash "$reap" --dry-run --scratch-older-than 0 >"$sandbox/output"
  check "a $link link to a deleted scratch root is followed" output_has "would kill pid $left_behind "
done

: >"$REAP_ORPHAN_TESTS_LOG"
ln -s "$sandbox/scratch" "$sandbox/scratch-link"
ln -s scratch-link "$sandbox/scratch-chain"
REAP_ORPHAN_TESTS_SCRATCH_ROOT="$sandbox/scratch-chain" /bin/bash "$reap" --dry-run --scratch-older-than 0 >"$sandbox/output"
check "a chain of links to the scratch root is followed to the end" output_has "would kill pid $shell_in_scratch "
REAP_ORPHAN_TESTS_SCRATCH_ROOT="$sandbox/scratch-link" /bin/bash "$reap" --older-than 0 --scratch-older-than 0 >"$sandbox/output"
check "an orphaned test runner in the scratch root is killed" dead "$runner_in_scratch"
check "an orphan that is not node in the scratch root is killed" dead "$shell_in_scratch"
check "an orphan next to the scratch root is kept" alive "$next_to_scratch"
check "a scratch process whose parent is alive is kept" alive "$attached_in_scratch"
check "a process that is both a test worker and in scratch is logged once" [ "$(grep -c "killed pid $worker_in_scratch " "$REAP_ORPHAN_TESTS_LOG")" -eq 1 ]
kill "$next_to_scratch" "$attached_in_scratch" 2>/dev/null || true

cat >"$sandbox/fakebin/ps" <<EOF
#!/usr/bin/env bash
cat <<'LIST'
  $me   201     1    02:00:00 sleep 1
  $me   202     1    01:59:59 sleep 2
LIST
EOF
cat >"$sandbox/fakebin/lsof" <<EOF
#!/usr/bin/env bash
printf 'p201\\nfcwd\\nn$sandbox/scratch/a\\np202\\nfcwd\\nn$sandbox/scratch/b\\n'
EOF
chmod +x "$sandbox/fakebin/lsof"
PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" --dry-run >"$sandbox/output"
check "a scratch process 2 hours old is reaped" output_has "would kill pid 201 after 2h00m"
check "a scratch process a second under 2 hours is kept" eval '! output_has "pid 202 "'
PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" --dry-run -s 119 >"$sandbox/output"
check "-s is the short form of --scratch-older-than" output_has "would kill pid 202 "

own_scratch="/private/tmp/claude-$me"
mkdir -p "$own_scratch"
cat >"$sandbox/fakebin/ps" <<EOF
#!/usr/bin/env bash
cat <<'LIST'
  $me   301     1    03:00:00 sleep 1
  $me   302     1    03:00:00 sleep 2
  $me   303     1       31:00 node /elsewhere/node_modules/ava/lib/worker/base.js
LIST
EOF
cat >"$sandbox/fakebin/lsof" <<EOF
#!/usr/bin/env bash
printf 'p301\\nfcwd\\nn$own_scratch/a\\np302\\nfcwd\\nn$own_scratch\\n'
EOF
REAP_ORPHAN_TESTS_SCOPE= REAP_ORPHAN_TESTS_SCRATCH_ROOT= PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" --dry-run >"$sandbox/output"
check "the default scratch root is the user's /private/tmp/claude-<uid>" output_has "would kill pid 301 "
check "a process working in the scratch root itself is not inside it" eval '! output_has "pid 302 "'
check "an unscoped run reaps test processes anywhere" output_has "would kill pid 303 "
cat >"$sandbox/fakebin/lsof" <<EOF
#!/usr/bin/env bash
printf 'p301\\nfcwd\\nn/Users/someone\\n'
EOF
REAP_ORPHAN_TESTS_SCOPE= REAP_ORPHAN_TESTS_SCRATCH_ROOT="$sandbox/no-parent/Users" PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" --dry-run >"$sandbox/output"
check "a scratch root whose parent is missing matches nothing" eval '! output_has "pid 301 "'
rm "$sandbox/fakebin/lsof"

rm "$sandbox/fakebin/ps"
lsof_calls="$sandbox/lsof-calls"
cat >"$sandbox/fakebin/lsof" <<EOF
#!/usr/bin/env bash
calls=\$((\$(cat "$lsof_calls" 2>/dev/null || echo 0) + 1))
echo "\$calls" >"$lsof_calls"
folder="$scratch"
[ "\$calls" -le "\$CALLS_IN_SCRATCH" ] || folder=/elsewhere
printf 'p%s\\nfcwd\\nn%s\\n' "\$MOVER" "\$folder"
EOF
chmod +x "$sandbox/fakebin/lsof"

reap_mover() {
  rm -f "$lsof_calls"
  CALLS_IN_SCRATCH="$1" MOVER="$2" PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" --scratch-older-than 0 ${3:+--older-than "$3"} >"$sandbox/output"
}

stubborn_orphan() {
  cd "$scratch" && orphan bash -c "trap '' TERM; exec sleep 300"
}

mover="$(stubborn_orphan)"
sleepers="$sleepers $mover"
reap_mover 1 "$mover"
check "a process that left scratch before the signal is not signalled" eval '[ ! -s "$sandbox/output" ]'
reap_mover 2 "$mover"
check "a process that left scratch during the grace period gets SIGTERM" output_has "killed pid $mover "
check "a process that left scratch during the grace period is not SIGKILLed" alive "$mover"
check "a process that left scratch during the grace period is logged as spared" log_has "spared pid $mover "
reap_mover 99 "$mover"
check "a process still in scratch after the grace period is SIGKILLed" dead "$mover"

recycled="$sandbox/recycled"
cat >"$sandbox/fakebin/lsof" <<EOF
#!/usr/bin/env bash
[ -e "$recycled.listed" ] && : >"$recycled"
: >"$recycled.listed"
printf 'p%s\\nfcwd\\nn%s\\n' "\$MOVER" "$scratch"
EOF
cat >"$sandbox/fakebin/ps" <<EOF
#!/usr/bin/env bash
case " \$* " in
  *" -p "*) [ -e "$recycled" ] && { echo "1 01-00:00:00 another program"; exit 0; } ;;
esac
exec /bin/ps "\$@"
EOF
chmod +x "$sandbox/fakebin/ps"
successor="$(stubborn_orphan)"
sleepers="$sleepers $successor"
MOVER="$successor" PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" --scratch-older-than 0 >"$sandbox/output"
check "a pid recycled while its folder was read is not signalled" eval '[ ! -s "$sandbox/output" ]'
rm "$sandbox/fakebin/ps"
cat >"$sandbox/fakebin/lsof" <<EOF
#!/usr/bin/env bash
printf 'p%s\\nfcwd\\nn/elsewhere\\n' "\$MOVER"
EOF

moving_worker="$(cd "$scratch" && orphan node "$scratch/node_modules/vitest/dist/workers/forks.js")"
MOVER="$moving_worker" PATH="$sandbox/fakebin:$PATH" /bin/bash "$reap" --older-than 0 >"$sandbox/output"
check "a test worker that left scratch is still killed" dead "$moving_worker"

bad_status=0
"$reap" --scratch-older-than soon >/dev/null 2>&1 || bad_status=$?
check "a non-numeric scratch age exits 2" [ "$bad_status" -eq 2 ]

listed_options="$(sed -n '/^NODE_VALUE_OPTIONS=/,/)"$/p' "$reap" | tr ' \\' '\n\n' | grep -E '^-' | sed 's/)"$//' | sort -u)"
help_options="$(node --help | awk '/^  -/ { spec = $0; sub(/^ +/, "", spec); split(spec, columns, /  +/); spec = columns[1]; if (spec !~ /[^[]=/) next; sub(/=.*/, "", spec); n = split(spec, parts, /, */); for (i = 1; i <= n; i++) if (parts[i] ~ /^-/) print parts[i] }' | sort -u)"
missing_options="$(comm -13 <(echo "$listed_options") <(echo "$help_options"))"
check "every node option that takes a value is listed (node $(node --version))" [ -z "$missing_options" ]
[ -z "$missing_options" ] || echo "  missing: $missing_options"

seq 1 6000 >"$REAP_ORPHAN_TESTS_LOG"
idle_script "$sandbox/trim/node_modules/ava/lib/worker/base.js"
trimmed_worker="$(orphan node "$sandbox/trim/node_modules/ava/lib/worker/base.js")"
/bin/bash "$reap" --older-than 0 >/dev/null
check "the log is trimmed to its last 5000 lines" [ "$(wc -l <"$REAP_ORPHAN_TESTS_LOG" | tr -d ' ')" -eq 5000 ]
check "a trimmed log keeps the newest kill" eval 'tail -n 1 "$REAP_ORPHAN_TESTS_LOG" | grep -qF "killed pid $trimmed_worker "'

help_status=0
"$reap" --help >"$sandbox/output" || help_status=$?
check "--help exits 0" [ "$help_status" -eq 0 ]
check "--help explains the age threshold" output_has "--older-than"

bad_status=0
"$reap" --nope >/dev/null 2>&1 || bad_status=$?
check "an unknown option exits 2" [ "$bad_status" -eq 2 ]

bad_status=0
"$reap" --older-than soon >/dev/null 2>&1 || bad_status=$?
check "a non-numeric age exits 2" [ "$bad_status" -eq 2 ]

bad_status=0
"$reap" --older-than >/dev/null 2>&1 || bad_status=$?
check "a missing age exits 2" [ "$bad_status" -eq 2 ]

plist="$(cd "$(dirname "$0")/.." && pwd)/Library/LaunchAgents/com.kikobeats.reap-orphan-tests.plist"
check "the launch agent plist is valid" plutil -lint -s "$plist"
check "the launch agent runs the script from the dotfiles checkout" grep -qF 'exec "$HOME/dotfiles/bin/reap-orphan-tests"' "$plist"

exit "$failures"
