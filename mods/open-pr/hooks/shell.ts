const QUOTED_MARK = '""'
const PLAIN_WORD = /^[\w./@:+-]+$/
const LINE_CONTINUATION = /\\\r?\n/g
const HEREDOC_START = /<<(-?)[ \t]*(['"]?)(\w+)\2/y
const WORD_SEPARATORS = /[\s;&|()]+/
const GIT_BINARY = /(?:^|\/)git$/
const GIT_OPTIONS_TAKING_A_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path'])

export type GitInvocation = { options: string[]; subcommand: string | undefined }

export const isPlainWord = (text: string): boolean => PLAIN_WORD.test(text)

const plainWordOrMark = (text: string): string => (isPlainWord(text) ? text : QUOTED_MARK)

const closingDoubleQuoteFrom = (command: string, start: number): number => {
  for (let index = start; index < command.length; index++) {
    if (command[index] === '\\') index++
    else if (command[index] === '"') return index
  }
  return -1
}

const endOfHeredocBody = (command: string, lineEnd: number, word: string, allowsTabs: boolean): number => {
  for (let lineStart = lineEnd + 1; lineStart <= command.length; ) {
    const nextNewline = command.indexOf('\n', lineStart)
    const lineStop = nextNewline === -1 ? command.length : nextNewline
    const line = command.slice(lineStart, lineStop)
    if ((allowsTabs ? line.replace(/^\t+/, '') : line).trimEnd() === word) return lineStop
    if (nextNewline === -1) return -1
    lineStart = nextNewline + 1
  }
  return -1
}

export const shellWithoutQuotedText = (command: string): string => {
  const source = command.replace(LINE_CONTINUATION, ' ')
  const pendingHeredocs: { word: string; allowsTabs: boolean }[] = []
  let shell = ''
  let index = 0
  while (index < source.length) {
    const char = source[index]
    if (char === '\n' && pendingHeredocs.length > 0) {
      let bodyEnd = index
      for (const heredoc of pendingHeredocs.splice(0)) {
        bodyEnd = endOfHeredocBody(source, bodyEnd, heredoc.word, heredoc.allowsTabs)
        if (bodyEnd === -1) return shell
      }
      shell += '\n'
      index = bodyEnd
      continue
    }
    if (char === "'") {
      const close = source.indexOf("'", index + 1)
      if (close === -1) return `${shell}${QUOTED_MARK}`
      shell += plainWordOrMark(source.slice(index + 1, close))
      index = close + 1
      continue
    }
    if (char === '"') {
      const close = closingDoubleQuoteFrom(source, index + 1)
      if (close === -1) return `${shell}${QUOTED_MARK}`
      shell += plainWordOrMark(source.slice(index + 1, close))
      index = close + 1
      continue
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
    index++
  }
  return shell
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
