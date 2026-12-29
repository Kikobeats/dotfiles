import type { EngineInterface, Register } from 'claude-code'

type OrcaCommand = {
  name: string
  description: string
  argumentHint: string
  script: string
  options: (args: string, sessionId: () => Promise<string>) => Promise<string[]>
}

type Answer = { ok: boolean; text: string }

const SCRIPT_TIMEOUT_MS = 300_000
const FAILED_EXIT_CODE = 1
const LAUNCH = /\borca[\s\\]+(?:agent[\s\\]+launch|terminal[\s\\]+(?:create|split)|worktree[\s\\]+create)\b/
const LIST_TABS = ['orca', 'terminal', 'list', '--limit', '10000', '--json']
const LIST_TIMEOUT_MS = 5000

const JSON_REPLY = /^(?:\{(?:\r?\n(?![{}])[^\n]*)*\n\}|\{.*\}$)/gm
const WHOLE_HANDLE = /^term_[\w-]+$/

const createdBy = (reply: string): string[] => {
  try {
    const { outcome, launch, terminal, split, startupTerminal, agentTerminalHandle } = JSON.parse(reply).result
    const created = [outcome, launch?.outcome, terminal?.surface && terminal, split, startupTerminal]
    return [...created.map(tab => tab?.handle), agentTerminalHandle].map(String)
  } catch {
    return []
  }
}

export const launchedTabs = (output: string, existing: ReadonlySet<string>): string[] =>
  [...new Set(output.match(JSON_REPLY)?.flatMap(createdBy))].filter(handle => WHOLE_HANDLE.test(handle) && !existing.has(handle))

const openTabs = async ($: EngineInterface): Promise<ReadonlySet<string>> => {
  const { exitCode, stdout } = await $.process.run(LIST_TABS, { timeoutMs: LIST_TIMEOUT_MS })
  if (exitCode !== 0) throw new Error('orca did not list the open tabs')
  return new Set(JSON.parse(stdout).result.terminals.map(({ handle }: { handle: string }) => handle))
}

const reviewIn = (agent: string): OrcaCommand => ({
  name: `review-${agent}`,
  description: `Start /microlink-loop-review for this branch's pull request, or a given one, in a ${agent} tab in Orca`,
  argumentHint: '[pr url or number]',
  script: `scripts/review/${agent}/start.mjs`,
  options: async args => [`--target=${args}`]
})

export const COMMANDS: readonly OrcaCommand[] = [
  {
    name: 'fork-tab',
    description: 'Fork this conversation into a new Orca tab, keeping the full history, optionally with a first prompt',
    argumentHint: '[first prompt]',
    script: 'scripts/fork-tab/start.mjs',
    options: async (args, sessionId) => ['--session', await sessionId(), `--prompt=${args}`]
  },
  reviewIn('claude'),
  reviewIn('gemini'),
  reviewIn('grok')
]

const lastLine = (text: string): string | undefined =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .at(-1)

export const answerOf = ({ exitCode, stdout, stderr }: { exitCode: number; stdout: string; stderr: string }, name: string): Answer => ({
  ok: exitCode === 0,
  text: lastLine(stdout) ?? lastLine(stderr) ?? `${name}: exited with code ${exitCode} and said nothing`
})

const commandResult = ({ ok, text }: Answer) => ({
  text,
  isTextDisplayOnly: true as const,
  ...(ok ? {} : { exitCode: FAILED_EXIT_CODE })
})

const CHAT_ID = {
  name: 'chat-id',
  description: 'Copy a reference to this chat, to paste into another one: "check <reference>"',
  argumentHint: ''
}

const chatReference = (id: string, configDir?: string): string => `chat ${id} (transcript: ${configDir || '~/.claude'}/projects/*/${id}.jsonl)`

const couldNotRun = (name: string, reason: string) => commandResult({ ok: false, text: `${name}: could not run: ${reason}` })

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await Promise.allSettled([...COMMANDS, CHAT_ID].map(({ name, description, argumentHint }) => $.command.register({ name, description, argumentHint })))
    return next(e)
  })

  on('tool.run', { tool: 'Bash' }, async ($, e, next) => {
    if (!LAUNCH.test(e.command)) return next(e)
    const self = await $.env.get('ORCA_TERMINAL_HANDLE')
    const home = await $.env.get('HOME')
    const dir = (await $.env.get('CLAUDE_CONFIG_DIR')) || (home && `${home}/.claude`)
    if (!self || !dir) return next(e)
    const listing = openTabs($)
    await listing.catch(() => {})
    const ran = await next(e)
    try {
      const output = (ran.result as { stdout?: string } | undefined)?.stdout ?? ran.text ?? ''
      await Promise.all(launchedTabs(output, await listing).map(child => $.fs.write(`${dir}/tabs/${child}`, self, { ifVersion: 0 })))
    } catch (error) {
      $.ui.status(`orca-tabs: could not record the new tab's parent: ${error}`)
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('command.run', { command: CHAT_ID.name }, async ($, e) => {
    const reference = chatReference(await $.session.id(), await $.env.get('CLAUDE_CONFIG_DIR'))
    const copied = await $.ui.copy({ text: reference })
    return commandResult(
      copied.isCopied ? { ok: true, text: `Copied: ${reference}` } : { ok: false, text: `Not copied (${copied.reason}), select it: ${reference}` }
    )
  }).catch(($, e, next) => couldNotRun(CHAT_ID.name, next.error.message ?? next.error.kind))

  for (const command of COMMANDS) {
    on('command.run', { command: command.name }, async ($, e) => {
      const options = await command.options(e.args.trim(), () => $.session.id())
      const ran = await $.process.run(['node', `${$.plugin.root}/${command.script}`, ...options], { timeoutMs: SCRIPT_TIMEOUT_MS })
      return commandResult(answerOf(ran, command.name))
    }).catch(($, e, next) => couldNotRun(command.name, next.error.message ?? next.error.kind))
  }
}
