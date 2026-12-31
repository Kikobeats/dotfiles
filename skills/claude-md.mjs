import * as os from 'os'
import { promises as fs } from 'fs'
import { join, dirname } from 'path'

// Pull jbarbier/CLAUDE.md fresh on every run, swap the author name for mine,
// then symlink rendered files into every agent's expected path.
//
// Claude/grok: base CLAUDE.md + modular ~/.claude/rules/* (no paste → no double-load).
// A rule that replaces an upstream section drops it (REPLACED_SECTIONS): Claude
// Code refuses instruction files past 150k characters in total.
// Codex: AGENTS.md = base + rules inlined, without the ones marked CLAUDE_ONLY.
// agy: the same text in two files, because it truncates each one past a cap.
const UPSTREAM =
  'https://raw.githubusercontent.com/jbarbier/CLAUDE.md/main/CLAUDE.md'

const HOME = os.homedir()
const SOURCE_DIR = join(HOME, '.config', 'claude-md')
export const SOURCE_BASE = join(SOURCE_DIR, 'CLAUDE.md')
const SOURCE_AGENTS = join(SOURCE_DIR, 'AGENTS.md')
const RULES_DIR = join(SOURCE_DIR, 'rules')
const GEMINI_DIR = join(SOURCE_DIR, 'gemini')
const GEMINI_FILES = ['GEMINI.md', 'AGENTS.md']
const GEMINI_SOURCES = GEMINI_FILES.map(name => join(GEMINI_DIR, name))
const GEMINI_FILE_CAP = 24_000
const CLAUDE_ONLY = /^# .*\r?\n\r?\nClaude Code only/
const LOCAL_RULES_DIR = join(import.meta.dirname, 'rules')

const REPLACED_SECTIONS = ['## Branching']
const HUMAN_MERGES = 'A human merges it; you do not, unless Julien says so.'
const CLAUDE_MERGES = 'Then review, watch and merge it as autonomy.md says.'

/** Local rule files in this package → ~/.claude/rules/<name> (+ inlined into AGENTS.md unless CLAUDE_ONLY) */
export const RULES = [
  'autonomy.md',
  'branching.md',
  'clean-code.md',
  'models.md',
  'orca.md',
  'pending.md',
  'performance.md',
  'pr-review.md',
  'processes.md',
  'time.md'
]

export const LINKS = [
  ['.claude/CLAUDE.md', SOURCE_BASE],
  ['.codex/AGENTS.md', SOURCE_AGENTS],
  ...GEMINI_FILES.map((name, i) => [`.gemini/${name}`, GEMINI_SOURCES[i]]),
  ...RULES.map(name => [`.claude/rules/${name}`, join(RULES_DIR, name)])
]

export const staleRules = names =>
  names.filter(name => name.endsWith('.md') && !RULES.includes(name))

const pruneStaleRules = async () => {
  const linkedDir = join(HOME, '.claude', 'rules')
  const namesOf = (entries, isKind) => entries.filter(isKind).map(entry => entry.name)
  const [sources, links] = await Promise.all(
    [RULES_DIR, linkedDir].map(dir => fs.readdir(dir, { withFileTypes: true }).catch(() => []))
  )
  const ownedLinks = await Promise.all(
    staleRules(namesOf(links, entry => entry.isSymbolicLink())).map(async name => {
      const path = join(linkedDir, name)
      const target = await fs.readlink(path).catch(() => null)
      return target && dirname(target) === RULES_DIR ? path : null
    })
  )
  const staleSources = staleRules(namesOf(sources, entry => entry.isFile()))
  const removed = [...staleSources.map(name => join(RULES_DIR, name)), ...ownedLinks.filter(Boolean)]
  await Promise.all(removed.map(path => fs.rm(path)))
  return removed
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/

const markOutsideFences = lines => {
  let openFence = null
  return lines.map(line => {
    const marker = line.match(FENCE)?.[1]
    if (openFence) {
      if (marker?.[0] === openFence[0] && marker.length >= openFence.length) openFence = null
      return false
    }
    if (marker) {
      openFence = marker
      return false
    }
    return true
  })
}

export const dropSection = (markdown, heading) => {
  const lines = markdown.split('\n')
  const outsideFence = markOutsideFences(lines)
  const isHeading = (index, matches) => outsideFence[index] && matches(lines[index])
  const start = lines.findIndex((line, index) =>
    isHeading(index, () => line === heading || line.startsWith(`${heading} `))
  )
  if (start === -1) {
    throw new Error(`Upstream CLAUDE.md has no "${heading}" section to drop`)
  }
  const next = lines.findIndex(
    (line, index) => index > start && isHeading(index, () => line.startsWith('## '))
  )
  const end = next === -1 ? lines.length : next
  return [...lines.slice(0, start), ...lines.slice(end)].join('\n')
}

const sectionsOf = markdown => {
  const lines = markdown.split('\n')
  const outsideFence = markOutsideFences(lines)
  const starts = lines.flatMap((line, index) => (index === 0 || (outsideFence[index] && /^##? /.test(line)) ? [index] : []))
  return starts.map((start, i) => lines.slice(start, starts[i + 1]).join('\n'))
}

export const splitForGemini = markdown => {
  const fits = text => Buffer.byteLength(text) <= GEMINI_FILE_CAP
  const parts = sectionsOf(markdown).reduce((packed, section) => {
    if (packed.length === 0) return [section]
    const grown = `${packed.at(-1)}\n${section}`
    return fits(grown) ? [...packed.slice(0, -1), grown] : [...packed, section]
  }, [])
  if (parts.length > GEMINI_FILES.length || !parts.every(fits)) {
    throw new Error(`The rules do not fit in ${GEMINI_FILES.length} agy files of ${GEMINI_FILE_CAP} bytes`)
  }
  return GEMINI_FILES.map((_, i) => parts[i] ?? '')
}

export const inlineRules = (base, rules) => [base, ...rules.filter(rule => !CLAUDE_ONLY.test(rule))].join('\n')

const letClaudeMerge = markdown => {
  if (!markdown.includes(HUMAN_MERGES)) {
    throw new Error(`Upstream CLAUDE.md no longer says "${HUMAN_MERGES}"`)
  }
  return markdown.replace(HUMAN_MERGES, CLAUDE_MERGES)
}

export const renderBase = upstream =>
  letClaudeMerge(REPLACED_SECTIONS.reduce(dropSection, upstream)).replaceAll('Julien', 'Kiko')

const homePath = path => path.replace(HOME, '~')
const kB = bytes => `${(bytes / 1024).toFixed(1)} kB`

const link = async ([target, source]) => {
  const dest = join(HOME, target)
  await fs.mkdir(dirname(dest), { recursive: true })
  const existing = await fs.lstat(dest).catch(() => null)
  // back up a real file before replacing it; symlinks are disposable
  let backedUp = false
  if (existing && !existing.isSymbolicLink()) {
    await fs.rename(dest, `${dest}.bak`)
    backedUp = true
  } else if (existing) {
    await fs.rm(dest)
  }
  await fs.symlink(source, dest)
  return { dest, source, backedUp }
}

export const installClaudeMd = async ({ task: nest } = {}) => {
  const step = nest
    ? (title, fn) => nest(title, fn)
    : async (title, fn) => {
        const api = {
          setOutput: message => console.log(`  → ${message}`)
        }
        console.log(`• ${title}`)
        await fn(api)
      }

  await Promise.all([RULES_DIR, GEMINI_DIR].map(dir => fs.mkdir(dir, { recursive: true })))

  let upstream
  let rules
  await step('Fetch upstream + rules', async ({ setOutput }) => {
    ;[upstream, ...rules] = await Promise.all([
      fetch(UPSTREAM).then(async response => {
        if (!response.ok) {
          throw new Error(`Failed to fetch ${UPSTREAM}: ${response.status}`)
        }
        return response.text()
      }),
      ...RULES.map(name => fs.readFile(join(LOCAL_RULES_DIR, name), 'utf8'))
    ])
    setOutput(
      [
        `${kB(upstream.length)} jbarbier/CLAUDE.md`,
        ...RULES.map((name, i) => `${kB(rules[i].length)} ${name}`)
      ].join(', ')
    )
  })

  const base = renderBase(upstream)
  const agents = inlineRules(base, rules)
  const geminiParts = splitForGemini(agents)

  await step(`Write ${homePath(SOURCE_DIR)}`, async ({ setOutput }) => {
    await Promise.all([
      fs.writeFile(SOURCE_BASE, base),
      fs.writeFile(SOURCE_AGENTS, agents),
      ...GEMINI_SOURCES.map((source, i) => fs.writeFile(source, geminiParts[i])),
      ...RULES.map((name, i) => fs.writeFile(join(RULES_DIR, name), rules[i]))
    ])
    setOutput(
      `CLAUDE.md ${kB(base.length)} (Claude/grok + rules/); AGENTS.md ${kB(agents.length)} (Codex, rules inlined), gemini/ ${geminiParts.map(part => kB(Buffer.byteLength(part))).join(' + ')} (agy)`
    )
  })

  await step('Prune rules no longer listed', async ({ setOutput }) => {
    const removed = await pruneStaleRules()
    setOutput(removed.length > 0 ? removed.map(homePath).join(', ') : 'none')
  })

  for (const [target, source] of LINKS) {
    await step(`Link ~/${target}`, async ({ setOutput }) => {
      const { dest, backedUp } = await link([target, source])
      setOutput(
        backedUp
          ? `backed up ${homePath(dest)}.bak → ${homePath(source)}`
          : homePath(source)
      )
    })
  }
}
