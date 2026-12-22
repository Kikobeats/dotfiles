# Processes

- MUST: A script that runs a command with a timeout starts it in its own process
  group and kills the whole group. `subprocess.run(timeout=)` in Python and
  `spawn(..., { timeout })` in Node signal only the direct child, so behind
  `npx`, `pnpm` or `sh -c` the real work keeps running with no parent.
  Python: `Popen(..., start_new_session=True)`, then `os.killpg(p.pid, SIGKILL)`.
  Node: `spawn(..., { detached: true })`, then
  `process.kill(-child.pid, 'SIGKILL')`.
