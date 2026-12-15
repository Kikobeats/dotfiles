import * as os from 'os'
import { promises as fs } from 'fs'
import { dirname, join } from 'path'

const HOME = os.homedir()
const CONFIG = join(HOME, '.grok', 'config.toml')
const NAME = String.raw`features|"features"|'features'`
const KEY = String.raw`cursor_hook_entries|"cursor_hook_entries"|'cursor_hook_entries'`
const BARE_KEY = String.raw`[A-Za-z0-9_-]+`
const QUOTED_KEY = String.raw`"(?:\\.|[^"\\\n])*"|'(?:[^'\n])*'`
const TOML_KEY = String.raw`(?:${BARE_KEY}|${QUOTED_KEY})`
const TABLE_HEADER = new RegExp(
  String.raw`^\s*\[\[?\s*${TOML_KEY}(?:\s*\.\s*${TOML_KEY})*\s*\]\]?\s*(?:#.*)?$`
)
const FEATURES_HEADER = new RegExp(String.raw`^\s*\[\s*(?:${NAME})\s*\]\s*(?:#.*)?$`)
const KEY_LINE = new RegExp(String.raw`^(\s*)(?:${KEY})\s*=\s*(\S+)`)
const DOTTED_KEY = new RegExp(String.raw`^(\s*)(?:${NAME})\s*\.\s*(?:${KEY})\s*=\s*(\S+)`)
const OPEN_DOTTED_KEY = new RegExp(String.raw`^(\s*)(?:${NAME})\s*\.\s*(?:${KEY})\s*=\s*$`)
const OPEN_KEY = new RegExp(String.raw`^(\s*)(?:${KEY})\s*=\s*$`)
const DOTTED_FEATURE = new RegExp(String.raw`^\s*(?:${NAME})\s*\.`)
const FEATURES_ASSIGN = new RegExp(String.raw`^\s*(?:${NAME})\s*=`)
const ARRAY_FEATURES = new RegExp(String.raw`^\s*\[\[\s*(?:${NAME})\s*\]\]\s*(?:#.*)?$`)

const homePath = path => path.replace(HOME, '~')

const withTrailingNewline = (lines, newline) => [...lines, ''].join(newline)

const closingAt = (line, index, delimiter) => {
  while (index < line.length) {
    if (delimiter === '"""' && line[index] === '\\') {
      index += 2
      continue
    }
    if (line.startsWith(delimiter, index)) {
      const quote = delimiter[0]
      let run = delimiter.length
      while (line[index + run] === quote) run += 1
      if (run > 5) return index
      return index + run - delimiter.length
    }
    index += 1
  }
  return -1
}

const oddTriple = line => {
  let index = 0
  let quote = null
  while (index < line.length) {
    const character = line[index]
    if (quote) {
      if (character === '\\' && quote === '"') {
        index += 2
        continue
      }
      if (character === quote) quote = null
      index += 1
      continue
    }
    if (character === '#') return null
    if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
      const delimiter = line.slice(index, index + 3)
      const closeAt = closingAt(line, index + 3, delimiter)
      if (closeAt === -1) return { delimiter, at: index }
      index = closeAt + 3
      continue
    }
    if (character === '"' || character === "'") quote = character
    index += 1
  }
  return null
}

const untilMultiline = line => {
  const opened = oddTriple(line)
  if (!opened) return { text: line, delimiter: null }
  return { text: line.slice(0, opened.at), delimiter: opened.delimiter }
}

const withoutMultilineStrings = lines => {
  const visible = []
  const opened = []
  let delimiter = null
  for (const line of lines) {
    let shown
    if (delimiter) {
      const closeAt = closingAt(line, 0, delimiter)
      if (closeAt === -1) {
        visible.push('')
        opened.push(null)
        continue
      }
      shown = untilMultiline(line.slice(closeAt + delimiter.length))
    } else {
      shown = untilMultiline(line)
    }
    delimiter = shown.delimiter
    visible.push(shown.text)
    opened.push(shown.delimiter)
  }
  return { visible, opened }
}

const closingLine = (lines, index, delimiter) => {
  for (let cursor = index + 1; cursor < lines.length; cursor++) {
    if (closingAt(lines[cursor], 0, delimiter) !== -1) return cursor
  }
  return -1
}

const closerStandsAlone = (line, delimiter) => {
  const closeAt = closingAt(line, 0, delimiter)
  const tail = line.slice(closeAt + delimiter.length).trim()
  return tail === '' || tail.startsWith('#')
}

const replaceOpenValue = (lines, opened, index, match, key) => {
  const delimiter = opened[index]
  const end = closingLine(lines, index, delimiter)
  if (end === -1 || !closerStandsAlone(lines[end], delimiter)) return false
  lines.splice(index, end - index + 1, `${match[1]}${key} = true`)
  return true
}

const insertBesideDotted = (lines, visible, opened, index) => {
  const delimiter = opened[index]
  if (delimiter) {
    const end = closingLine(lines, index, delimiter)
    return end === -1 ? index : end + 1
  }
  let depth = bracketDelta(visible[index])
  if (depth <= 0) return index + 1
  for (let cursor = index + 1; cursor < visible.length; cursor++) {
    depth += bracketDelta(visible[cursor])
    if (depth <= 0) return cursor + 1
  }
  return index
}

const rejectOpenValue = () => {
  throw new Error('config.toml has a features value this editor cannot update safely')
}

const indexesMatching = (visible, from, to, test) => {
  const indexes = []
  for (let index = from; index < to; index++) {
    if (test(visible[index], index)) indexes.push(index)
  }
  return indexes
}

const bracketDelta = line => {
  let depth = 0
  let index = 0
  let quote = null
  while (index < line.length) {
    const character = line[index]
    if (quote) {
      if (character === '\\' && quote === '"') {
        index += 2
        continue
      }
      if (character === quote) quote = null
      index += 1
      continue
    }
    if (character === '#') break
    if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
      const delimiter = line.slice(index, index + 3)
      const closeAt = closingAt(line, index + 3, delimiter)
      index = closeAt === -1 ? line.length : closeAt + 3
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      index += 1
      continue
    }
    if (character === '[') depth += 1
    else if (character === '{') depth += 1
    else if (character === ']') depth -= 1
    else if (character === '}') depth -= 1
    index += 1
  }
  return depth
}

const tableFrom = (visible, from) => {
  let depth = 0
  for (let index = from; index < visible.length; index++) {
    if (depth === 0 && TABLE_HEADER.test(visible[index])) return index
    depth += bracketDelta(visible[index])
  }
  return visible.length
}

const indexAtDepth = (visible, named, pattern) => {
  let depth = 0
  for (let index = 0; index < visible.length; index++) {
    if (depth === 0 && pattern.test(named[index])) return index
    depth += bracketDelta(visible[index])
  }
  return -1
}

const setKey = (lines, index, match, key) => {
  if (match[2] === 'true') return
  lines[index] = `${match[1]}${key} = true`
}

const assignmentEnd = (visible, index, limit) => {
  let depth = bracketDelta(visible[index])
  if (depth <= 0) return index
  for (let cursor = index + 1; cursor < limit; cursor++) {
    depth += bracketDelta(visible[cursor])
    if (depth <= 0) return cursor
  }
  return -1
}

const replaceFlags = (
  lines,
  visible,
  named,
  opened,
  lineIndexes,
  openIndexes,
  linePattern,
  openPattern,
  key,
  limit
) => {
  const lineKeys = new Set(lineIndexes)
  const ordered = [...lineIndexes, ...openIndexes].sort((left, right) => right - left)
  for (const index of ordered) {
    if (!lineKeys.has(index)) {
      if (!replaceOpenValue(lines, opened, index, openPattern.exec(named[index]), key)) rejectOpenValue()
      continue
    }
    const match = linePattern.exec(named[index])
    const end = assignmentEnd(visible, index, limit)
    if (end === -1) rejectOpenValue()
    if (end === index) setKey(lines, index, match, key)
    else lines.splice(index, end - index + 1, `${match[1]}${key} = true`)
  }
}

const insertInSection = (lines, start, end) => {
  let insertAt = end
  while (insertAt > start + 1 && lines[insertAt - 1].trim() === '') insertAt--
  lines.splice(insertAt, 0, 'cursor_hook_entries = true')
}

const valueEnd = (text, start) => {
  let index = start
  let quote = null
  let depth = 0
  let started = false
  while (index < text.length) {
    const character = text[index]
    if (quote) {
      if (character === '\\' && quote === '"') {
        index += 2
        continue
      }
      if (character === quote) quote = null
      index += 1
      if (quote === null && depth === 0) return index
      continue
    }
    if (character === ' ' || character === '\t') {
      const dateTime =
        character === ' ' &&
        /^\d{4}-\d{2}-\d{2}$/.test(text.slice(start, index)) &&
        /^\d{2}:\d{2}:\d{2}/.test(text.slice(index + 1))
      if (depth === 0 && started && !dateTime) return index
      index += 1
      continue
    }
    if (text.startsWith('"""', index) || text.startsWith("'''", index)) {
      const delimiter = text.slice(index, index + 3)
      const closeAt = closingAt(text, index + 3, delimiter)
      index = closeAt + 3
      started = true
      if (depth === 0) return index
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      started = true
      index += 1
      continue
    }
    if (character === '[' || character === '{') {
      depth += 1
      started = true
      index += 1
      continue
    }
    if (character === ']' || character === '}') {
      if (depth === 0) return started ? index : -1
      depth -= 1
      index += 1
      if (depth === 0) return index
      continue
    }
    if (character === ',' && depth === 0) return started ? index : -1
    started = true
    index += 1
  }
  return started && quote === null && depth === 0 ? index : -1
}

const BASIC_ESCAPE = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' }
const BARE_NAME = /^[A-Za-z0-9_-]+$/

const segmentEnd = (text, index) => {
  const character = text[index]
  if (character === '"') {
    let cursor = index + 1
    while (cursor < text.length) {
      if (text[cursor] === '\\') {
        cursor += 2
        continue
      }
      if (text[cursor] === '"') return cursor + 1
      cursor += 1
    }
    return -1
  }
  if (character === "'") {
    const closeAt = text.indexOf("'", index + 1)
    return closeAt === -1 ? -1 : closeAt + 1
  }
  const match = /^[A-Za-z0-9_-]+/.exec(text.slice(index))
  return match ? index + match[0].length : -1
}

const keyEnd = (text, index) => {
  let cursor = segmentEnd(text, index)
  if (cursor === -1) return -1
  while (true) {
    let look = cursor
    while (text[look] === ' ' || text[look] === '\t') look += 1
    if (text[look] !== '.') return cursor
    look += 1
    while (text[look] === ' ' || text[look] === '\t') look += 1
    const next = segmentEnd(text, look)
    if (next === -1) return -1
    cursor = next
  }
}

const decodeBasic = body => {
  let out = ''
  for (let index = 0; index < body.length; index++) {
    if (body[index] !== '\\') {
      out += body[index]
      continue
    }
    const next = body[index + 1]
    if (BASIC_ESCAPE[next] !== undefined) {
      out += BASIC_ESCAPE[next]
      index += 1
      continue
    }
    const size = next === 'u' ? 4 : next === 'U' ? 8 : 0
    const hex = size === 0 ? '' : body.slice(index + 2, index + 2 + size)
    if (size === 0 || hex.length !== size || !/^[0-9A-Fa-f]+$/.test(hex)) return null
    const code = Number.parseInt(hex, 16)
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null
    out += String.fromCodePoint(code)
    index += 1 + size
  }
  return out
}

const keyIdentity = raw => {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"')) return decodeBasic(trimmed.slice(1, -1))
  if (trimmed.startsWith("'")) return trimmed.slice(1, -1)
  return trimmed
}

const flagKey = raw => keyIdentity(raw) === 'cursor_hook_entries'

const pathSegments = line => {
  let index = 0
  while (line[index] === ' ' || line[index] === '\t') index += 1
  const segments = []
  while (index < line.length) {
    const end = segmentEnd(line, index)
    if (end === -1) return segments
    const name = keyIdentity(line.slice(index, end))
    if (name === null) return segments
    segments.push(name)
    index = end
    while (line[index] === ' ' || line[index] === '\t') index += 1
    if (line[index] !== '.') return segments
    index += 1
    while (line[index] === ' ' || line[index] === '\t') index += 1
  }
  return segments
}

const blocksFlag = (segments, inFeatures) =>
  inFeatures
    ? segments[0] === 'cursor_hook_entries' && segments.length > 1
    : segments[0] === 'features' && segments[1] === 'cursor_hook_entries' && segments.length > 2

const flagIsATable = (lines, from, to, inFeatures) => {
  for (let index = from; index < to; index++) {
    if (blocksFlag(pathSegments(lines[index]), inFeatures)) return true
  }
  return false
}

const headerSegments = line => {
  const match = /^\s*\[\[?\s*([\s\S]*?)\s*\]\]?\s*(?:#.*)?$/.exec(line)
  if (!match) return null
  return pathSegments(match[1])
}

const headerBlocksFlag = segments =>
  segments[0] === 'features' && segments[1] === 'cursor_hook_entries'

const revealKeys = line => {
  let index = 0
  let out = ''
  while (index < line.length) {
    if (line[index] === '#') return out + line.slice(index)
    if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
      const delimiter = line.slice(index, index + 3)
      const closeAt = closingAt(line, index + 3, delimiter)
      const end = closeAt === -1 ? line.length : closeAt + 3
      out += line.slice(index, end)
      index = end
      continue
    }
    if (line[index] === "'") {
      const closeAt = line.indexOf("'", index + 1)
      const end = closeAt === -1 ? line.length : closeAt + 1
      out += line.slice(index, end)
      index = end
      continue
    }
    if (line[index] === '"') {
      const end = segmentEnd(line, index)
      if (end === -1) return out + line.slice(index)
      const decoded = decodeBasic(line.slice(index + 1, end - 1))
      out += decoded !== null && BARE_NAME.test(decoded) ? `"${decoded}"` : line.slice(index, end)
      index = end
      continue
    }
    out += line[index]
    index += 1
  }
  return out
}

const inlineFlagSpan = body => {
  let index = 0
  while (index < body.length) {
    while (body[index] === ' ' || body[index] === '\t') index += 1
    if (index >= body.length || body[index] === '#') return null
    const end = keyEnd(body, index)
    if (end === -1) return { broken: true }
    const equals = /^\s*=\s*/.exec(body.slice(end))
    if (!equals) return { broken: true }
    const valueAt = end + equals[0].length
    const valueTo = valueEnd(body, valueAt)
    if (valueTo === -1) return { broken: true }
    if (blocksFlag(pathSegments(body.slice(index, end)), true)) return { broken: true }
    if (flagKey(body.slice(index, end))) {
      return {
        from: index,
        to: valueTo,
        literalTrue: body.slice(valueAt, valueTo).trim() === 'true'
      }
    }
    index = valueTo
    while (body[index] === ' ' || body[index] === '\t') index += 1
    if (index >= body.length || body[index] === '#') return null
    if (body[index] !== ',') return { broken: true }
    index += 1
  }
  return null
}

const inlineMatch = line => {
  let index = 0
  while (line[index] === ' ' || line[index] === '\t') index += 1
  const nameEnd = segmentEnd(line, index)
  if (nameEnd === -1 || keyIdentity(line.slice(index, nameEnd)) !== 'features') return null
  const after = /^\s*=\s*\{/.exec(line.slice(nameEnd))
  if (!after) return null
  const start = nameEnd + after[0].length
  index = start
  let quote = null
  let depth = 1
  while (index < line.length) {
    const character = line[index]
    if (quote) {
      if (character === '\\' && quote === '"') {
        index += 2
        continue
      }
      if (character === quote) quote = null
      index += 1
      continue
    }
    if (character === '#') {
      return null
    }
    if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
      const delimiter = line.slice(index, index + 3)
      const closeAt = closingAt(line, index + 3, delimiter)
      index = closeAt + 3
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      index += 1
      continue
    }
    if (character === '{') {
      depth += 1
      index += 1
      continue
    }
    if (character === '}') {
      depth -= 1
      if (depth === 0) {
        const rest = line.slice(index + 1).trim()
        if (rest !== '' && !rest.startsWith('#')) return null
        return { body: line.slice(start, index) }
      }
      index += 1
      continue
    }
    index += 1
  }
  return null
}

const enableInline = (lines, index, body) => {
  const span = inlineFlagSpan(body)
  if (span?.broken) rejectOpenValue()
  if (span) {
    if (span.literalTrue) return
    const next = `${body.slice(0, span.from)}cursor_hook_entries = true${body.slice(span.to)}`
    lines[index] = lines[index].replace(body, () => next)
    return
  }
  const trimmed = body.trim()
  lines[index] =
    trimmed === ''
      ? lines[index].replace(/\{\s*\}/, '{ cursor_hook_entries = true }')
      : lines[index].replace('{', '{ cursor_hook_entries = true,')
}

export const enableCursorHookEntries = text => {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const lines = source.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const { visible, opened } = withoutMultilineStrings(lines)
  const named = visible.map(revealKeys)
  if (
    visible.some(line => {
      const segments = headerSegments(line)
      return segments !== null && headerBlocksFlag(segments)
    })
  ) {
    rejectOpenValue()
  }

  const start = indexAtDepth(visible, named, FEATURES_HEADER)
  if (start !== -1) {
    const end = tableFrom(visible, start + 1)
    if (flagIsATable(visible, start + 1, end, true)) rejectOpenValue()
    const keys = indexesMatching(named, start + 1, end, line => KEY_LINE.test(line))
    const openKeys = indexesMatching(
      named,
      start + 1,
      end,
      (line, index) => OPEN_KEY.test(line) && opened[index]
    )
    replaceFlags(
      lines,
      visible,
      named,
      opened,
      keys,
      openKeys,
      KEY_LINE,
      OPEN_KEY,
      'cursor_hook_entries',
      end
    )
    if (keys.length === 0 && openKeys.length === 0) insertInSection(lines, start, end)
    return withTrailingNewline(lines, newline)
  }

  if (indexAtDepth(visible, named, ARRAY_FEATURES) !== -1) {
    throw new Error('config.toml defines features as an array of tables, so the flag was not written')
  }
  const rootEnd = tableFrom(visible, 0)
  const root = visible.slice(0, rootEnd)
  const namedRoot = named.slice(0, rootEnd)
  if (flagIsATable(visible, 0, rootEnd, false)) rejectOpenValue()
  const dotted = indexesMatching(named, 0, rootEnd, line => DOTTED_KEY.test(line))
  const openDotted = indexesMatching(
    named,
    0,
    rootEnd,
    (line, index) => OPEN_DOTTED_KEY.test(line) && opened[index]
  )
  replaceFlags(
    lines,
    visible,
    named,
    opened,
    dotted,
    openDotted,
    DOTTED_KEY,
    OPEN_DOTTED_KEY,
    'features.cursor_hook_entries',
    rootEnd
  )
  if (dotted.length || openDotted.length) return withTrailingNewline(lines, newline)

  let lastFeatureKey = -1
  for (let index = 0; index < rootEnd; index++) {
    if (DOTTED_FEATURE.test(named[index])) lastFeatureKey = index
  }
  if (lastFeatureKey !== -1) {
    lines.splice(
      insertBesideDotted(lines, visible, opened, lastFeatureKey),
      0,
      'features.cursor_hook_entries = true'
    )
    return withTrailingNewline(lines, newline)
  }

  const inline = root.findIndex(line => inlineMatch(line))
  if (inline !== -1) {
    enableInline(lines, inline, inlineMatch(root[inline]).body)
    return withTrailingNewline(lines, newline)
  }
  if (namedRoot.some(line => FEATURES_ASSIGN.test(line))) rejectOpenValue()

  const prefix = lines.length ? [...lines, ''] : []
  return withTrailingNewline([...prefix, '[features]', 'cursor_hook_entries = true'], newline)
}

const readConfig = async path => {
  try {
    return await fs.readFile(path, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    return ''
  }
}

export const replaceFile = async (path, contents) => {
  let target = path
  let mode
  let followed = false
  try {
    const stat = await fs.lstat(path)
    if (stat.isSymbolicLink()) {
      followed = true
      target = await fs.realpath(path)
    }
    mode = (await fs.stat(target)).mode & 0o777
  } catch (error) {
    if (error?.code !== 'ENOENT' || followed) throw error
  }
  const temporary = `${target}.${process.pid}.tmp`
  try {
    await fs.writeFile(temporary, contents)
    if (mode !== undefined) await fs.chmod(temporary, mode)
    await fs.rename(temporary, target)
  } catch (error) {
    await fs.unlink(temporary).catch(() => {})
    throw error
  }
}

export const installGrokConfig = async ({ task: nest, path = CONFIG } = {}) => {
  const step = nest
    ? (title, fn) => nest(title, fn)
    : async (title, fn) => {
        console.log(`• ${title}`)
        await fn({
          setOutput: message => console.log(`  → ${message}`),
          setWarning: message => console.log(`  → ${message}`)
        })
      }

  await step(`Enable Cursor hooks in ${homePath(path)}`, async ({ setOutput, setWarning }) => {
    await fs.mkdir(dirname(path), { recursive: true })
    const text = await readConfig(path)
    let next
    try {
      next = enableCursorHookEntries(text)
    } catch (error) {
      if (!error?.message?.startsWith('config.toml')) throw error
      setWarning(error.message)
      return
    }
    if (next !== text) await replaceFile(path, next)
    setOutput('cursor_hook_entries = true')
  })
}
