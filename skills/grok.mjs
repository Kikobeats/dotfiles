import * as os from 'os'
import { promises as fs } from 'fs'
import { dirname, join } from 'path'

const HOME = os.homedir()
const CONFIG = join(HOME, '.grok', 'config.toml')
const FEATURES = '[features]'
const KEY_LINE = /^(\s*)cursor_hook_entries\s*=\s*(\S+)/

const homePath = path => path.replace(HOME, '~')

export const enableCursorHookEntries = text => {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text === '' ? [] : text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()

  let start = lines.findIndex(line => line.trim() === FEATURES)
  if (start === -1) {
    const prefix = lines.length ? [...lines, ''] : []
    return [...prefix, FEATURES, 'cursor_hook_entries = true', ''].join(newline)
  }

  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[.+\]\s*$/.test(lines[i])) {
      end = i
      break
    }
  }

  const section = lines.slice(start + 1, end)
  const key = section.findIndex(line => KEY_LINE.test(line))
  if (key === -1) {
    let insertAt = end
    while (insertAt > start + 1 && lines[insertAt - 1].trim() === '') insertAt--
    lines.splice(insertAt, 0, 'cursor_hook_entries = true')
  } else {
    const match = KEY_LINE.exec(section[key])
    if (match[2] !== 'true') lines[start + 1 + key] = `${match[1]}cursor_hook_entries = true`
  }

  return [...lines, ''].join(newline)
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
    let text = ''
    try {
      text = await fs.readFile(CONFIG, 'utf8')
    } catch {
      text = ''
    }
    const next = enableCursorHookEntries(text)
    if (next !== text) await fs.writeFile(CONFIG, next)
    setOutput('cursor_hook_entries = true')
  })
}
