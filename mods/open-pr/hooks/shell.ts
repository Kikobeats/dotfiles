const QUOTED_MARK = '""'
const PLAIN_WORD = /^[\w./@:+-]+$/
const HEREDOC_START = /<<(-?)[ \t]*(['"]?)(\w+)\2/y
const WORD_SEPARATORS = /[\s;&|()]+/
const GIT_BINARY = /(?:^|\/)git$/
const GIT_OPTIONS_TAKING_A_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path'])

export type GitInvocation = { options: string[]; subcommand: string | undefined }

export const isPlainWord = (text: string): boolean => PLAIN_WORD.test(text)

const plainWordOrMark = (text: string): string => (isPlainWord(text) ? text : QUOTED_MARK)

type Scan = { shell: string; end: number }

export type ReadShell = { shell: string; quotedSubstitutions: string[] }

const UNTERMINATED = -1
const MAX_NESTING = 32

const COMMENT_MAY_FOLLOW = /[\s;&|(]/
const ESCAPED_WORD_CHAR = /[\w./@:+-]/
const ESCAPED_OTHER_CHAR = '_'

const closingEscapedFrom = (source: string, start: number, mark: string): number => {
  for (let index = start; index < source.length; index++) {
    if (source[index] === '\\') index++
    else if (source[index] === mark) return index
  }
  return UNTERMINATED
}



const closingDoubleQuoteFrom = (source: string, start: number, nesting: number, quotedSubstitutions: string[]): number => {
  for (let index = start; index < source.length; index++) {
    const char = source[index]
    if (char === '\\') index++
    else if (char === '"') return index
    else if (char === '`') {
      index = closingEscapedFrom(source, index + 1, '`')
      if (index === UNTERMINATED) return UNTERMINATED
    } else if (char === '$' && source[index + 1] === '(') {
      const inner = scanShell(source, index + 2, nesting + 1, quotedSubstitutions)
      if (inner.end === UNTERMINATED) return UNTERMINATED
      quotedSubstitutions.push(inner.shell)
      index = inner.end - 1
    }
  }
  return UNTERMINATED
}

const endOfHeredocBody = (source: string, lineEnd: number, word: string, allowsTabs: boolean): number => {
  for (let lineStart = lineEnd + 1; lineStart <= source.length; ) {
    const nextNewline = source.indexOf('\n', lineStart)
    const lineStop = nextNewline === -1 ? source.length : nextNewline
    const line = source.slice(lineStart, lineStop)
    if ((allowsTabs ? line.replace(/^\t+/, '') : line) === word) return lineStop
    if (nextNewline === -1) return UNTERMINATED
    lineStart = nextNewline + 1
  }
  return UNTERMINATED
}

const scanShell = (source: string, start: number, nesting: number, quotedSubstitutions: string[]): Scan => {
  const isSubstitution = nesting > 0
  if (nesting > MAX_NESTING) return { shell: '', end: UNTERMINATED }
  const pendingHeredocs: { word: string; allowsTabs: boolean }[] = []
  let shell = ''
  let depth = 0
  let isWordStart = true
  let index = start
  while (index < source.length) {
    const char = source[index]
    if (char === '\\') {
      const isLineContinuation = source[index + 1] === '\n'
      const escaped = source[index + 1] ?? ''
      if (!isLineContinuation) shell += ESCAPED_WORD_CHAR.test(escaped) ? escaped : ESCAPED_OTHER_CHAR
      isWordStart &&= isLineContinuation
      index += 2
      continue
    }
    if (char === '#' && isWordStart) {
      const lineEnd = source.indexOf('\n', index)
      index = lineEnd === -1 ? source.length : lineEnd
      continue
    }
    if (char === '$' && source[index + 1] === "'") {
      const close = closingEscapedFrom(source, index + 2, "'")
      if (close === UNTERMINATED) return { shell: `${shell}${QUOTED_MARK}`, end: UNTERMINATED }
      shell += QUOTED_MARK
      isWordStart = false
      index = close + 1
      continue
    }
    if (char === '\n' && pendingHeredocs.length > 0) {
      let bodyEnd = index
      for (const heredoc of pendingHeredocs.splice(0)) {
        bodyEnd = endOfHeredocBody(source, bodyEnd, heredoc.word, heredoc.allowsTabs)
        if (bodyEnd === UNTERMINATED) return { shell, end: UNTERMINATED }
      }
      shell += '\n'
      isWordStart = true
      index = bodyEnd
      continue
    }
    if (char === "'" || char === '"') {
      const close = char === "'" ? source.indexOf("'", index + 1) : closingDoubleQuoteFrom(source, index + 1, nesting, quotedSubstitutions)
      if (close === UNTERMINATED) return { shell: `${shell}${QUOTED_MARK}`, end: UNTERMINATED }
      shell += plainWordOrMark(source.slice(index + 1, close))
      isWordStart = false
      index = close + 1
      continue
    }
    if (char === '$' && source[index + 1] === '(') {
      const inner = scanShell(source, index + 2, nesting + 1, quotedSubstitutions)
      if (inner.end === UNTERMINATED) return { shell: `${shell}$(${inner.shell}`, end: UNTERMINATED }
      shell += `$(${inner.shell})`
      isWordStart = false
      index = inner.end
      continue
    }
    if (isSubstitution && char === '(') depth++
    if (isSubstitution && char === ')') {
      if (depth === 0) return { shell, end: index + 1 }
      depth--
    }
    if (char === '<' && source.startsWith('<<<', index)) {
      shell += '<<<'
      index += 3
      continue
    }
    HEREDOC_START.lastIndex = index
    const heredoc = char === '<' ? HEREDOC_START.exec(source) : null
    if (heredoc?.[3]) {
      pendingHeredocs.push({ word: heredoc[3], allowsTabs: heredoc[1] === '-' })
      shell += ' '
      index += heredoc[0].length
      continue
    }
    shell += char
    isWordStart = COMMENT_MAY_FOLLOW.test(char ?? '')
    index++
  }
  return { shell, end: isSubstitution ? UNTERMINATED : index }
}

export const readShell = (command: string): ReadShell | null => {
  const quotedSubstitutions: string[] = []
  const scan = scanShell(command, 0, 0, quotedSubstitutions)
  return scan.end === UNTERMINATED ? null : { shell: scan.shell, quotedSubstitutions }
}

export const gitInvocationsIn = (shell: string): GitInvocation[] => {
  const words = shell.split(WORD_SEPARATORS).filter(Boolean)
  const invocations: GitInvocation[] = []
  let index = 0
  while (index < words.length) {
    if (!GIT_BINARY.test(words[index] ?? '')) {
      index++
      continue
    }
    const options: string[] = []
    index++
    for (let option = words[index]; option?.startsWith('-'); option = words[index]) {
      options.push(option)
      index += GIT_OPTIONS_TAKING_A_VALUE.has(option) ? 2 : 1
    }
    invocations.push({ options, subcommand: words[index] })
  }
  return invocations
}
