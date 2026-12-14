import * as os from 'os'
import { promises as fs } from 'fs'
import { dirname, join } from 'path'

const HOME = os.homedir()
const CONFIG = join(HOME, '.grok', 'config.toml')
const TABLE_HEADER = /^\s*\[[^\]]+\]\s*(?:#.*)?$/
const FEATURES_HEADER = /^\s*\[\s*(?:features|"features"|'features')\s*\]\s*(?:#.*)?$/
const KEY_LINE = /^(\s*)cursor_hook_entries\s*=\s*(\S+)/
const DOTTED_KEY = /^(\s*)features\.cursor_hook_entries\s*=\s*(\S+)/
const DOTTED_FEATURE = /^\s*features\./

const homePath = path => path.replace(HOME, '~')

const withTrailingNewline = (lines, newline) => [...lines, ''].join(newline)

const setKey = (lines, index, match, key) => {
  if (match[2] === 'true') return
  lines[index] = `${match[1]}${key} = true`
}

export const enableCursorHookEntries = text => {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text === '' ? [] : text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()

  const start = lines.findIndex(line => FEATURES_HEADER.test(line))
  if (start !== -1) {
    let end = lines.length
    for (let index = start + 1; index < lines.length; index++) {
      if (TABLE_HEADER.test(lines[index])) {
        end = index
        break
      }
    }
    const key = lines.slice(start + 1, end).findIndex(line => KEY_LINE.test(line))
    if (key === -1) {
      let insertAt = end
      while (insertAt > start + 1 && lines[insertAt - 1].trim() === '') insertAt--
      lines.splice(insertAt, 0, 'cursor_hook_entries = true')
    } else setKey(lines, start + 1 + key, KEY_LINE.exec(lines[start + 1 + key]), 'cursor_hook_entries')
    return withTrailingNewline(lines, newline)
  }

  const firstTable = lines.findIndex(line => TABLE_HEADER.test(line))
  const rootEnd = firstTable === -1 ? lines.length : firstTable
  const dotted = lines.slice(0, rootEnd).findIndex(line => DOTTED_KEY.test(line))
  if (dotted !== -1) {
    setKey(lines, dotted, DOTTED_KEY.exec(lines[dotted]), 'features.cursor_hook_entries')
    return withTrailingNewline(lines, newline)
  }

  let lastFeatureKey = -1
  for (let index = 0; index < rootEnd; index++) {
    if (DOTTED_FEATURE.test(lines[index])) lastFeatureKey = index
  }
  if (lastFeatureKey !== -1) {
    lines.splice(lastFeatureKey + 1, 0, 'features.cursor_hook_entries = true')
    return withTrailingNewline(lines, newline)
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

const replaceFile = async (path, contents) => {
  const temporary = `${path}.${process.pid}.tmp`
  try {
    await fs.writeFile(temporary, contents)
    await fs.rename(temporary, path)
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
