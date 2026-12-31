#!/bin/bash
WAIT_MS=${ORCA_MAIL_WAIT_MS:-30000}
RETRY_SECONDS=${ORCA_MAIL_RETRY_SECONDS:-30}
TAKEOVER_SECONDS=$((WAIT_MS / 1000 + 5))
EMPTY_PAUSE_SECONDS=1
MAX_FAILURES=3
MAX_WAKES_IN_A_ROW=5
MAX_WAKE_BYTES=80000
LONG_MAIL_DAYS=7
WAKE_CLAUDE=2

HERE=$(cd "$(dirname "$0")" && pwd)
MAILBOX=${ORCA_MAIL_DIR:-$HOME/.local/state/orca-mail}/$ORCA_TERMINAL_HANDLE
LOCK=$MAILBOX/lock
LISTENER=$MAILBOX/listener
WAKES=$MAILBOX/wakes
BATCH=$MAILBOX/batch
shopt -s nullglob

runs_in_an_orca_chat() {
  [ -n "$ORCA_TERMINAL_HANDLE" ] && [ "$CLAUDE_CODE_ENTRYPOINT" = cli ] || return 1
  case $(ps -o command= -p "$PPID") in *claude*) ;; *) return 1 ;; esac
}

print_mail() {
  local max_bytes=$1 printed=0 message taken size
  for message in "$MAILBOX"/mail-*; do
    size=$(wc -c 2>/dev/null < "$message") || continue
    [ -z "$max_bytes" ] || [ $printed -eq 0 ] || [ $((printed + size)) -le "$max_bytes" ] || return 0
    taken=$MAILBOX/taken-$$-${message##*/}
    mv "$message" "$taken" 2>/dev/null || continue
    if [ $printed -eq 0 ]; then
      keep_long_mail
      cat "$HERE/intro.txt"
    fi
    printed=$((printed + size))
    cat "$taken" && rm -f "$taken"
  done
  [ $printed -gt 0 ]
}

keep_long_mail() {
  local long=("$MAILBOX"/long-*)
  [ ${#long[@]} -eq 0 ] || touch "${long[@]}"
}

prune_long_mail() {
  local undelivered=("$MAILBOX"/mail-* "$MAILBOX"/taken-*)
  [ ${#undelivered[@]} -gt 0 ] || find "$MAILBOX" -name 'long-*' -mtime +$LONG_MAIL_DAYS -delete
}

return_unprinted_mail() {
  local taken name
  for taken in "$MAILBOX"/taken-*; do
    name=${taken##*/taken-}
    kill -0 "${name%%-*}" 2>/dev/null || mv "$taken" "$MAILBOX/${name#*-}"
  done
}

is_typed_prompt() {
  case $1 in
    *'"prompt":"<task-notification>'*) return 1 ;;
    *'"hook_event_name":"UserPromptSubmit"'*) return 0 ;;
    *) return 1 ;;
  esac
}

is_orca_announcement() {
  [[ $1 =~ \"prompt\":\"(\\n)?You\ have\ [0-9]+\ (new\ )?orchestration\ message ]]
}

wakes_so_far() { cat "$WAKES" 2>/dev/null || echo 0; }

is_listener() {
  case $(ps -o command= -p "$1" 2>/dev/null) in *orca-mail*mail.sh*listen*) ;; *) return 1 ;; esac
}

claim_listener() {
  local pid claude
  exec 9>> "$LOCK"
  if ! lockf -s -t 0 9; then
    read -r pid claude 2>/dev/null < "$LISTENER"
    if is_listener "$pid"; then
      [ "$claude" != "$PPID" ] || return 1
      kill "$pid" 2>/dev/null
    fi
    lockf -s -t "$TAKEOVER_SECONDS" 9 || return 1
  fi
  echo "$$ $PPID" > "$LISTENER"
}

has_no_mail() {
  [ ! -s "$BATCH" ] || grep -qE '"messages": ?\[\]' "$BATCH"
}

sort_mail() {
  local terminated=
  trap 'terminated=yes' TERM
  if has_no_mail || (trap '' TERM && exec node "$HERE/sort.mjs" "$MAILBOX" "$1" < "$BATCH" 2>/dev/null); then
    rm -f "$BATCH"
  else
    mv "$BATCH" "$MAILBOX/mail-unreadable-$$-$SECONDS-wake"
  fi
  trap 'exit 0' TERM
  [ -z "$terminated" ] || exit 0
}

pause() {
  sleep "$1" 9>&- &
  wait $!
}

wait_for_mail() {
  local started=$SECONDS status
  orca orchestration check --wait --timeout-ms "$WAIT_MS" --terminal "$ORCA_TERMINAL_HANDLE" --full --json \
    > "$BATCH" 2>/dev/null &
  wait $!
  status=$?
  if [ $status -eq 0 ] && has_no_mail && [ $((SECONDS - started)) -lt $EMPTY_PAUSE_SECONDS ]; then
    pause $EMPTY_PAUSE_SECONDS
  fi
  return $status
}

wake_if_needed() {
  local pressing=("$MAILBOX"/mail-*-wake)
  [ ${#pressing[@]} -gt 0 ] || return 0
  local wake=$(($(wakes_so_far) + 1)) max_bytes=$MAX_WAKE_BYTES
  [ $wake -lt $MAX_WAKES_IN_A_ROW ] || max_bytes=
  trap '' TERM
  if print_mail $max_bytes >&2; then
    echo $wake > "$WAKES"
    exit $WAKE_CLAUDE
  fi
  trap 'exit 0' TERM
}

listen() {
  local input failures=0 announced=
  mkdir -p "$MAILBOX"
  input=$(cat)
  is_typed_prompt "$input" && rm -f "$WAKES"
  is_orca_announcement "$input" && announced=announced
  [ "$(wakes_so_far)" -lt $MAX_WAKES_IN_A_ROW ] || return 0
  claim_listener || return 0
  trap 'rm -f "$LISTENER"' EXIT
  trap 'exit 0' TERM INT HUP
  return_unprinted_mail
  sort_mail
  prune_long_mail
  while kill -0 "$PPID" 2>/dev/null; do
    wake_if_needed
    if wait_for_mail; then
      failures=0
      sort_mail $announced
      announced=
    else
      failures=$((failures + 1))
      if grep -qs '"from_handle"' "$BATCH"; then
        sort_mail $announced
        announced=
      else
        sort_mail
      fi
      if [ $failures -ge $MAX_FAILURES ]; then
        wake_if_needed
        return 0
      fi
      pause "$RETRY_SECONDS"
    fi
  done
}

runs_in_an_orca_chat || exit 0
case $1 in
  listen) listen ;;
  deliver) print_mail || true ;;
esac
