const OPEN_URL = [
  'if [ "$(uname)" = Darwin ]; then exec open "$1" </dev/null; fi',
  'command -v xdg-open >/dev/null 2>&1 || { echo "xdg-open not found" >&2; exit 127; }',
  'xdg-open "$1" >/dev/null 2>&1 </dev/null &',
  'opener=$!',
  'for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$opener" 2>/dev/null || break; sleep 0.2; done',
  'kill -0 "$opener" 2>/dev/null && exit 0',
  'wait "$opener" && exit 0',
  'status=$?',
  'echo "xdg-open failed with exit code $status" >&2',
  'exit "$status"'
].join('\n')

export const openUrlArgv = (url: string): string[] => ['sh', '-c', OPEN_URL, 'sh', url]
