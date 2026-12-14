import * as os from 'os'
import { promises as fs } from 'fs'
import { dirname, join } from 'path'

const HOME = os.homedir()
const CONFIG = join(HOME, '.grok', 'config.toml')
const NAME = String.raw`features|"features"|'features'`
const TABLE_HEADER = /^\s*\[\[?\s*[A-Za-z_"'][^\]\n,]*\]\]?\s*(?:#.*)?$/
const FEATURES_HEADER = new RegExp(String.raw`^\s*\[\s*(?:${NAME})\s*\]\s*(?:#.*)?$`)
const KEY_LINE = /^(\s*)cursor_hook_entries\s*=\s*(\S+)/
const DOTTED_KEY = new RegExp(String.raw`^(\s*)(?:${NAME})\s*\.\s*cursor_hook_entries\s*=\s*(\S+)`)
const DOTTED_FEATURE = new RegExp(String.raw`^\s*(?:${NAME})\s*\.`)
const INLINE_FEATURE = new RegExp(String.raw`^(\s*)(?:${NAME})\s*=\s*\{(.*)\}\s*(?:#.*)?$`)
const FEATURES_ASSIGN = new RegExp(String.raw`^\s*(?:${NAME})\s*=`)
const ARRAY_FEATURES = new RegExp(String.raw`^\s*\[\[\s*(?:${NAME})(?:\s*\.|\s*\])`)

const homePath = path => path.replace(HOME, '~')

const withTrailingNewline = (lines, newline) => [...lines, ''].join(newline)

const closingAt = (line, index, delimiter) => {
  while (index < line.length) {
    if (delimiter === '"""' && line[index] === '\\') {
      index += 2
      continue
    }
    if (line.startsWith(delimiter, index)) return index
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
      if (closeAt === -1) return delimiter
      index = closeAt + 3
      continue
    }
    if (character === '"' || character === "'") quote = character
    index += 1
  }
  return null
}

const withoutMultilineStrings = lines => {
  const visible = []
  let delimiter = null
  for (const line of lines) {
    if (delimiter) {
      visible.push('')
      if ((line.split(delimiter).length - 1) % 2 === 1) delimiter = null
      continue
    }
    const opened = oddTriple(line)
    if (opened) {
      delimiter = opened
      visible.push('')
      continue
    }
    visible.push(line)
  }
  return visible
}

const setKey = (lines, index, match, key) => {
  if (match[2] === 'true') return
  lines[index] = `${match[1]}${key} = true`
}

const insertInSection = (lines, start, end) => {
  let insertAt = end
  while (insertAt > start + 1 && lines[insertAt - 1].trim() === '') insertAt--
  lines.splice(insertAt, 0, 'cursor_hook_entries = true')
}

const INLINE_KEY = /(?:cursor_hook_entries|"cursor_hook_entries"|'cursor_hook_entries')\s*=\s*[^,\s}]+/

const enableInline = (lines, index, match) => {
  if (INLINE_KEY.test(match[2])) {
    if (!/(?:cursor_hook_entries|"cursor_hook_entries"|'cursor_hook_entries')\s*=\s*true\b/.test(match[2])) {
      lines[index] = lines[index].replace(INLINE_KEY, 'cursor_hook_entries = true')
    }
    return
  }
  const body = match[2].trim()
  lines[index] =
    body === ''
      ? lines[index].replace(/\{\s*\}/, '{ cursor_hook_entries = true }')
      : lines[index].replace('{', '{ cursor_hook_entries = true,')
}

export const enableCursorHookEntries = text => {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text === '' ? [] : text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const visible = withoutMultilineStrings(lines)

  const start = visible.findIndex(line => FEATURES_HEADER.test(line))
  if (start !== -1) {
    let end = lines.length
    for (let index = start + 1; index < lines.length; index++) {
      if (TABLE_HEADER.test(visible[index])) {
        end = index
        break
      }
    }
    const key = visible.slice(start + 1, end).findIndex(line => KEY_LINE.test(line))
    if (key === -1) insertInSection(lines, start, end)
    else setKey(lines, start + 1 + key, KEY_LINE.exec(visible[start + 1 + key]), 'cursor_hook_entries')
    return withTrailingNewline(lines, newline)
  }

  if (visible.some(line => ARRAY_FEATURES.test(line))) {
    throw new Error('config.toml defines features as an array of tables, so the flag was not written')
  }
  const firstTable = visible.findIndex(line => TABLE_HEADER.test(line))
  const rootEnd = firstTable === -1 ? lines.length : firstTable
  const root = visible.slice(0, rootEnd)
  const dotted = root.findIndex(line => DOTTED_KEY.test(line))
  if (dotted !== -1) {
    setKey(lines, dotted, DOTTED_KEY.exec(visible[dotted]), 'features.cursor_hook_entries')
    return withTrailingNewline(lines, newline)
  }

  let lastFeatureKey = -1
  for (let index = 0; index < rootEnd; index++) {
    if (DOTTED_FEATURE.test(visible[index])) lastFeatureKey = index
  }
  if (lastFeatureKey !== -1) {
    lines.splice(lastFeatureKey + 1, 0, 'features.cursor_hook_entries = true')
    return withTrailingNewline(lines, newline)
  }

  const inline = root.findIndex(line => INLINE_FEATURE.test(line))
  if (inline !== -1) {
    enableInline(lines, inline, INLINE_FEATURE.exec(visible[inline]))
    return withTrailingNewline(lines, newline)
  }
  if (root.some(line => FEATURES_ASSIGN.test(line))) {
    throw new Error('config.toml has a features value this editor cannot update safely')
  }

  const prefix = lines.length ? [...lines, ''] : []
  return withTrailingNewline([...prefix, '[features]', 'cursor_hook_entries = true'], newline)
}

const readConfig = async () => {
  try {
    return await fs.readFile(CONFIG, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    return ''
  }
}

export const replaceFile = async (path, contents) => {
  let target = path
  let mode
  try {
    const stat = await fs.lstat(path)
    if (stat.isSymbolicLink()) target = await fs.realpath(path)
    mode = (await fs.stat(target)).mode & 0o777
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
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

export const installGrokConfig = async ({ task: nest } = {}) => {
  const step = nest
    ? (title, fn) => nest(title, fn)
    : async (title, fn) => {
        console.log(`• ${title}`)
        await fn({ setOutput: message => console.log(`  → ${message}`) })
      }

  await step(`Enable Cursor hooks in ${homePath(CONFIG)}`, async ({ setOutput }) => {
    await fs.mkdir(dirname(CONFIG), { recursive: true })
    const text = await readConfig()
    const next = enableCursorHookEntries(text)
    if (next !== text) await replaceFile(CONFIG, next)
    setOutput('cursor_hook_entries = true')
  })
}
