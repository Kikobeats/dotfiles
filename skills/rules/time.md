# Times

Kiko reads every time in his own timezone. Converting is deterministic work:
run `date`, never do it in your head.

- MUST: Give every time you tell Kiko in his current local timezone, with the
  zone named: `20:23 CET`, not `19:23 UTC`.
- MUST: Read the zone from the machine at the moment you answer
  (`date +%Z%z`, or `readlink /etc/localtime`), never from memory: he travels
  and daylight saving moves the offset.
- MUST: Convert with a command, for example on macOS
  `date -r "$(TZ=UTC date -j -f '%Y-%m-%dT%H:%M:%SZ' '2026-12-16T19:23:00Z' +%s)" '+%H:%M %Z'`.
  The `TZ=UTC` matters: without it `date -j` reads the input as local time. Tool output, logs and APIs report UTC; never paste those times raw.
- SHOULD: For a time in the future, also say how far away it is
  ("20:23 CET, in about 55 minutes").
- SHOULD: Add the UTC time in parentheses only when Kiko will compare it
  against a UTC source (a log, a dashboard, a cron schedule).
