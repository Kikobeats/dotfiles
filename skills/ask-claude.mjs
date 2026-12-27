import { spawnSync } from 'node:child_process'

const TIMEOUT_MS = 300_000

export const askClaude = ({ model, rule, prompt, schema }) => {
  const [key] = schema.required
  const { status, stdout, stderr, error } = spawnSync(
    'claude',
    [
      '--print',
      '--model', model,
      '--system-prompt', rule,
      '--setting-sources', '',
      '--strict-mcp-config',
      '--tools', '',
      '--no-session-persistence',
      '--output-format', 'json',
      '--json-schema', JSON.stringify(schema)
    ],
    { input: prompt, encoding: 'utf8', timeout: TIMEOUT_MS }
  )

  if (error) throw error
  if (status !== 0) throw new Error(`claude exited ${status}: ${stderr || stdout}`)

  const value = JSON.parse(stdout)?.structured_output?.[key]
  if (value === undefined) throw new Error(`claude returned no structured_output.${key}: ${stdout}`)
  return value
}
