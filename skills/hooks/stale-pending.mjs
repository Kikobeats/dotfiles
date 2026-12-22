#!/usr/bin/env node
import { createHash } from 'crypto'
import { promises as fs } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

const CHUNK_BYTES = 4 * 1024 * 1024
const HEAD_BYTES = 8 * 1024 * 1024
const REPORT_BYTES = 16 * 1024
const NEWLINE = 10
const MARKER = '[pending-stale '
const BASH_CALL = '"name":"Bash"'
const NOTIFICATION = '<task-notification>'
const FAILED_RESULT = '"is_error":true'
const HINTS = [BASH_CALL, NOTIFICATION, FAILED_RESULT, MARKER]

const FORGE_WORD = /(?:\b|\\[nrt])(?:gh|glab)\b/
const REVIEW_PROMPT = /^\s*(?:<command-message>(?:microlink-)?loop-review<\/command-message>\s*<command-name>\/(?:microlink-)?loop-review<\/command-name>(?:\s*<command-args>[\s\S]*<\/command-args>)?\s*$|\/(?:microlink-)?loop-review(?:\s|$))/
const PREAMBLE_PROMPT = /^\s*<(?:local-command|command-name>|bash-|task-notification>)/
const HUMAN_ORIGIN = 'human'
const HEADLESS_ENTRYPOINT = /^sdk/
const SUMMARY = /<summary>([\s\S]*?)<\/summary>/
const WATCH_SUMMARY = /^(?:Background command|Monitor) /
const OUTPUT_IS_THE_REPORT = /^Background command /
const CLOSING_LINE = /^(?=.*(?:\/(?:pull|merge_requests|issues)\/\d+|[\w.-][#!]\d+))(?=.*\b(?:merged|closed)\b).*$/gim

const KEYWORDS = new Set(['!', '{', 'command', 'do', 'elif', 'else', 'exec', 'if', 'nohup', 'then', 'until', 'while'])
const TIMEOUT_VALUE_FLAGS = new Set(['-k', '-s', '--signal'])
const WRAPPERS = new Map([
  ['env', new Set(['-u', '--unset', '-C', '--chdir', '-P', '-a', '--argv0'])],
  ['gtimeout', TIMEOUT_VALUE_FLAGS],
  ['nice', new Set()],
  ['stdbuf', new Set(['-i', '--input', '-o', '--output', '-e', '--error'])],
  ['sudo', new Set(['-a', '-c', '-h', '-D', '--chdir', '-g', '--group', '-p', '--prompt', '-R', '--chroot', '-r', '--role', '-t', '--type', '-U', '--other-user', '-u', '--user', '--host'])],
  ['time', new Set(['-f', '--format', '-o', '--output'])],
  ['timeout', TIMEOUT_VALUE_FLAGS],
  ['xargs', new Set(['-a', '--arg-file', '-d', '--delimiter', '-E', '-I', '-J', '--process-slot-var'])]
])
const SUBSTITUTION_PLACEHOLDER = '$()'
const CASE_DEPTH_CHANGE = { case: 1, esac: -1 }
const SHORT_FLAGS = /^-[^-]/
const DURATION = /^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?[smhd]?$/i
const QUOTING_TOKEN = /^["'\\]/
const ENV_QUOTED_PART = /"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'/g
const ENV_STRING_WORD = /(?:\\[\s\S]|[^\s"'\\]|"(?:\\[\s\S]|[^"\\])*"|'[^']*')+/g
const ENV_SPLIT_STRING = /^(?:-[iv0]*S|--split-string=?)(.*)$/s
const SUDO_BOOLEAN_FLAGS = new Set('AbBEeHiKkLlnNPSsVv')
const FORGE_TOOL = /(?:^|\/)(?:gh|glab)$/
const NO_CHANGE_FLAGS = new Set(['--help', '-h', '--dry-run', '--web', '-w', '--disable-auto'])
const ASSIGNMENT = /^[A-Za-z_]\w*=/
const REPO_FLAGS = new Set(['-R', '--repo'])
const API_VALUE_FLAGS = new Set([
  '-X', '--method', '-f', '-F', '--field', '--raw-field', '--form', '--input', '-H', '--header', '--hostname',
  '-q', '--jq', '-t', '--template', '-p', '--preview', '--cache', '--output'
])
const VERBS = {
  pr: new Set(['create', 'new', 'merge', 'close', 'reopen', 'revert']),
  mr: new Set(['create', 'new', 'for', 'merge', 'accept', 'close', 'reopen']),
  issue: new Set(['create', 'new', 'close', 'reopen'])
}
const WRITE_METHOD = /^(?:POST|PUT|PATCH)$/i
const METHOD_FLAG = /^(?:-X|--method)=?(.*)$/
const BODY_FLAG = /^(?:-f|-F|--field|--raw-field|--input|--form)(?:$|=|[^-])/
const COLLECTION_OR_MERGE_PATH = /(?:^|\/)(?:(?:pulls|merge_requests|issues)|(?:pulls|merge_requests)\/[^/?]+\/merge)\/?(?:\?.*)?$/
const ITEM_PATH = /(?:^|\/)(?:pulls|merge_requests|issues)\/[^/?]+\/?(?:\?.*)?$/
const STATE_FIELD = /(?:^(?:-f|-F|--field=|--raw-field=)?|[?&])state(?:_event)?=/

const HEREDOC = /(?<!<)<<-?[ \t]*(?:\\|(['"]))?([A-Za-z_][\w-]*)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?![\w-])/g
const CODE_TOKEN = /'[^']*'|\\[\s\S]|(?<![^\s;|&()`])#[^\n]*|\$\(|[;|&()\n"]|[ \t]+|[^'"\\;|&()\n` \t$]+|[\s\S]/y
const QUOTED_TOKEN = /[^"\\$`]+|\\[\s\S]|\$\(|[\s\S]/y
const SEPARATOR = /^[;|&()\n]$/
const BLANK = /^(?:[ \t]+|\\\n)$/

const unquote = token => {
  if (/^['"].*['"]$/s.test(token)) return token.slice(1, -1)
  return token.startsWith('\\') ? token.slice(1) : token
}

const keepsCommandPosition = word => KEYWORDS.has(word) || word === 'time' || word.startsWith('-')

const statementsOf = command => {
  const source = command.replace(HEREDOC, '$3')
  const statements = []
  let index = 0

  const nextToken = pattern => {
    pattern.lastIndex = index
    const token = pattern.exec(source)?.[0]
    index += token?.length ?? 0
    return token
  }

  const readSubstitution = opener => {
    readCode(opener === '`' ? '`' : ')')
    return SUBSTITUTION_PLACEHOLDER
  }

  const readQuoted = () => {
    let text = ''
    for (let token = nextToken(QUOTED_TOKEN); token !== undefined && token !== '"'; token = nextToken(QUOTED_TOKEN)) {
      if (token === '$(' || token === '`') text += readSubstitution(token)
      else text += token
    }
    return text
  }

  const readCode = closer => {
    let words = []
    let word = null
    let depth = 0
    let openCases = 0
    let atCommandPosition = true
    let wordWasQuoted = false
    let isFunctionStatement = false
    const endWord = () => {
      if (word !== null) {
        if (atCommandPosition) openCases = Math.max(0, openCases + (CASE_DEPTH_CHANGE[word] ?? 0))
        if (words.length === 0) isFunctionStatement = word === 'function' && !wordWasQuoted
        atCommandPosition = (atCommandPosition && keepsCommandPosition(word)) || (word === '{' && isFunctionStatement && !words.includes('{'))
        words.push(word)
      }
      word = null
      wordWasQuoted = false
    }
    const endStatement = () => {
      endWord()
      statements.push(words)
      words = []
      atCommandPosition = true
    }
    for (let token = nextToken(CODE_TOKEN); token !== undefined; token = nextToken(CODE_TOKEN)) {
      if (token.startsWith('#')) continue
      const isBlank = BLANK.test(token)
      const isSeparator = SEPARATOR.test(token)
      if (isBlank || isSeparator) endWord()
      if (token === closer && (closer === '`' || (depth === 0 && openCases === 0))) break
      if (isSeparator) {
        if (token === '(') depth++
        else if (token === ')' && depth > 0) depth--
        endStatement()
      } else if (token === '$(' || token === '`') {
        word = (word ?? '') + readSubstitution(token)
      } else if (!isBlank) {
        wordWasQuoted = wordWasQuoted || QUOTING_TOKEN.test(token)
        word = (word ?? '') + (token === '"' ? readQuoted() : unquote(token))
      }
    }
    endStatement()
  }

  readCode()
  return statements
}

const argumentsAfterFlags = (words, valueFlags) =>
  words.filter((word, index) => !word.startsWith('-') && !valueFlags.has(words[index - 1]))

const methodOf = words => {
  for (const [index, word] of words.entries()) {
    const match = word.match(METHOD_FLAG)
    if (match) return match[1] || words[index + 1]
  }
  return words.some(word => BODY_FLAG.test(word)) ? 'POST' : 'GET'
}

const isApiWrite = words => {
  const [, endpoint] = argumentsAfterFlags(words, API_VALUE_FLAGS)
  if (!WRITE_METHOD.test(methodOf(words) ?? '')) return false
  return COLLECTION_OR_MERGE_PATH.test(endpoint) || (ITEM_PATH.test(endpoint) && words.some(word => STATE_FIELD.test(word)))
}

const takesNextWord = (word, valueFlags) => {
  if (valueFlags.has(word)) return true
  if (!SHORT_FLAGS.test(word)) return false
  const letters = [...word.slice(1)]
  return letters.findIndex(letter => valueFlags.has(`-${letter}`)) === letters.length - 1
}

const editsFiles = word => {
  if (word === '--edit') return true
  if (!SHORT_FLAGS.test(word)) return false
  const leadingBooleans = [...word.slice(1)].findIndex(letter => !SUDO_BOOLEAN_FLAGS.has(letter))
  const booleans = leadingBooleans === -1 ? word.slice(1) : word.slice(1, 1 + leadingBooleans)
  return booleans.includes('e')
}

const splitEnvString = text => {
  const rawWords = text.match(ENV_STRING_WORD) ?? []
  const commentAt = rawWords.findIndex(word => word.startsWith('#'))
  const words = commentAt === -1 ? rawWords : rawWords.slice(0, commentAt)
  return words.map(word => word.replace(ENV_QUOTED_PART, (_, double, single) => double ?? single))
}

const unwrap = words => {
  const valueFlags = WRAPPERS.get(words[0])
  if (!valueFlags) return words
  let index = 1
  while (index < words.length) {
    const word = words[index]
    const splitString = words[0] === 'env' && word.match(ENV_SPLIT_STRING)
    if (splitString) {
      const [, glued] = splitString
      const [command, rest] = glued ? [glued, words.slice(index + 1)] : [words[index + 1] ?? '', words.slice(index + 2)]
      return unwrap(['env', ...splitEnvString(command), ...rest])
    }
    if (words[0] === 'sudo' && editsFiles(word)) return []
    if (takesNextWord(word, valueFlags)) index += 2
    else if (word.startsWith('-') || ASSIGNMENT.test(word) || DURATION.test(word)) index += 1
    else break
  }
  return unwrap(words.slice(index))
}

const forgeArgumentsOf = statement => {
  const start = statement.findIndex(word => !KEYWORDS.has(word) && !ASSIGNMENT.test(word))
  const [tool = '', ...words] = start === -1 ? [] : unwrap(statement.slice(start))
  return FORGE_TOOL.test(tool) ? words : []
}

const changesState = statement => {
  const words = forgeArgumentsOf(statement)
  if (words.some(word => NO_CHANGE_FLAGS.has(word))) return false
  const [noun, verb] = argumentsAfterFlags(words, REPO_FLAGS)
  return noun === 'api' ? isApiWrite(words) : Boolean(VERBS[noun]?.has(verb))
}

const isStateChangingCommand = command => statementsOf(command).some(changesState)

const parseEntry = text => {
  try {
    return JSON.parse(text) ?? {}
  } catch {
    return {}
  }
}

const blocksOf = ({ message }) => (Array.isArray(message?.content) ? message.content : [])

const textOf = ({ message }) =>
  typeof message?.content === 'string'
    ? message.content
    : blocksOf({ message }).flatMap(block => (typeof block?.text === 'string' ? [block.text] : [])).join('\n')

const readRange = async (file, start, length) => {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await file.read(buffer, 0, length, start)
  return buffer.subarray(0, bytesRead)
}

async function * chunksFromEnd (file) {
  let position = (await file.stat()).size
  let carry = Buffer.alloc(0)
  while (position > 0) {
    const length = Math.min(CHUNK_BYTES, position)
    position -= length
    const buffer = Buffer.concat([await readRange(file, position, length), carry])
    const firstWholeLine = position === 0 ? 0 : buffer.indexOf(NEWLINE) + 1 || buffer.length
    carry = buffer.subarray(0, firstWholeLine)
    yield buffer.subarray(firstWholeLine)
  }
}

const lineAt = (chunk, index) => {
  const start = chunk.lastIndexOf(NEWLINE, index) + 1
  const newline = chunk.indexOf(NEWLINE, index)
  return { start, end: newline === -1 ? chunk.length : newline }
}

const hintedLinesNewestFirst = chunk => {
  const lines = new Map()
  for (const hint of HINTS) {
    let match = chunk.indexOf(hint)
    while (match !== -1) {
      const { start, end } = lineAt(chunk, match)
      lines.set(start, end)
      match = chunk.indexOf(hint, end)
    }
  }
  return [...lines].sort(([a], [b]) => b - a)
}

const startsBefore = (chunk, since) => {
  for (let start = 0; start < chunk.length;) {
    const { end } = lineAt(chunk, start)
    const at = Date.parse(parseEntry(chunk.toString('utf8', start, end)).timestamp)
    if (at) return at < since
    start = end + 1
  }
  return false
}

const notificationIn = entry => {
  const { attachment } = entry
  if (attachment?.commandMode === 'task-notification') return String(attachment.prompt)
  return entry.origin?.kind === 'task-notification' ? textOf(entry) : ''
}

const readTail = async path => {
  const file = await fs.open(path)
  try {
    const { size } = await file.stat()
    const length = Math.min(REPORT_BYTES, size)
    return (await readRange(file, size - length, length)).toString()
  } finally {
    await file.close()
  }
}

const closingReportIn = async notification => {
  const summary = notification.match(SUMMARY)?.[1] ?? ''
  if (!WATCH_SUMMARY.test(summary)) return
  const task = notification.match(/<task-id>(.*?)<\/task-id>/)?.[1]
  const event = notification.match(/<event>([\s\S]*?)<\/event>/)?.[1] ?? ''
  const outputFile = OUTPUT_IS_THE_REPORT.test(summary) && notification.match(/<output-file>(.*?)<\/output-file>/)?.[1]
  const output = outputFile ? await readTail(outputFile).catch(() => '') : ''
  const lines = `${event}\n${output}`.match(CLOSING_LINE)
  if (lines) return `${task}-${createHash('sha1').update(lines.map(line => line.trim()).join('\n')).digest('hex').slice(0, 12)}`
}

const changeIn = async (entry, failed) => {
  const call = blocksOf(entry).find(
    block =>
      block.type === 'tool_use' &&
      block.name === 'Bash' &&
      !failed.has(block.id) &&
      isStateChangingCommand(String(block.input?.command ?? ''))
  )
  return call ? call.id : closingReportIn(notificationIn(entry))
}

const latestChangeSince = async (path, since) => {
  const failed = new Set()
  const raised = new Set()
  let change = null
  const file = await fs.open(path)
  try {
    for await (const chunk of chunksFromEnd(file)) {
      for (const [start, end] of hintedLinesNewestFirst(chunk)) {
        const line = chunk.toString('utf8', start, end)
        const isCandidate = line.includes(BASH_CALL) ? FORGE_WORD.test(line) : true
        if (!isCandidate) continue
        const entry = parseEntry(line)
        for (const block of blocksOf(entry)) if (block.is_error === true) failed.add(block.tool_use_id)
        const at = Date.parse(entry.timestamp)
        if (!(at > since)) continue
        if (entry.isMeta || entry.attachment?.type?.startsWith('hook_')) {
          for (const [, id] of line.matchAll(/\[pending-stale ([\w-]+)\]/g)) raised.add(id)
        }
        if (change) continue
        const id = await changeIn(entry, failed)
        if (id) change = { id, at }
      }
      if (startsBefore(chunk, since)) break
    }
  } finally {
    await file.close()
  }
  return { change, raised }
}

const isSilentSession = async path => {
  const file = await fs.open(path)
  try {
    const { size } = await file.stat()
    const tail = (await readRange(file, Math.max(0, size - CHUNK_BYTES), Math.min(CHUNK_BYTES, size))).toString()
    const entrypoint = [...tail.matchAll(/"entrypoint":"([\w-]+)"/g)].at(-1)?.[1] ?? ''
    if (HEADLESS_ENTRYPOINT.test(entrypoint)) return true
    const head = (await readRange(file, 0, Math.min(HEAD_BYTES, size))).toString()
    for (const [line] of head.matchAll(/^.*"type":"user".*$/gm)) {
      const entry = parseEntry(line)
      const text = textOf(entry)
      if (entry.type !== 'user' || entry.isMeta || (entry.origin?.kind !== HUMAN_ORIGIN && (!text || PREAMBLE_PROMPT.test(text)))) continue
      return REVIEW_PROMPT.test(text)
    }
    return false
  } finally {
    await file.close()
  }
}

const subagentTranscriptsNewestFirst = async path => {
  const dir = join(path.replace(/\.jsonl$/, ''), 'subagents')
  const names = await fs.readdir(dir, { recursive: true }).catch(() => [])
  const transcripts = await Promise.all(
    names
      .filter(name => name.endsWith('.jsonl'))
      .map(async name => {
        const file = join(dir, name)
        const stats = await fs.stat(file).catch(() => null)
        return { file, modifiedAt: stats?.mtimeMs ?? 0 }
      })
  )
  return transcripts.sort((a, b) => b.modifiedAt - a.modifiedAt)
}

const latestSubagentChangeSince = async (path, since) => {
  let latest = null
  for (const { file, modifiedAt } of await subagentTranscriptsNewestFirst(path)) {
    const newerThan = latest?.at ?? since
    if (modifiedAt <= newerThan) break
    const { change } = await latestChangeSince(file, newerThan).catch(() => ({}))
    latest = change ?? latest
  }
  return latest
}

const writtenAt = async path => {
  try {
    return (await fs.stat(path)).mtimeMs
  } catch (error) {
    if (error.code === 'ENOENT') return 0
    throw error
  }
}

const readStdin = async () => {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString())
}

const main = async () => {
  const input = await readStdin()
  const { session_id: sessionId, transcript_path: path, stop_hook_active: isContinuation, agent_id: agentId } = input
  if (isContinuation || agentId || !path || !/^[\w-]+$/.test(sessionId ?? '')) return
  if (await isSilentSession(path)) return

  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  const pending = join(configDir, 'pending', `${sessionId}.md`)
  const since = await writtenAt(pending)

  const own = await latestChangeSince(path, since)
  const delegated = await latestSubagentChangeSince(path, own.change?.at ?? since)
  const latest = delegated ?? own.change
  if (!latest || own.raised.has(latest.id)) return

  const state = since ? 'is older than' : 'does not exist, but this chat made'
  const reason = `${pending} ${state} a change to a pull request or issue. Check live state and rewrite it now, as the pending list rule says, then stop. ${MARKER}${latest.id}]`
  console.log(JSON.stringify({ decision: 'block', reason }))
}

await main().catch(() => {})
