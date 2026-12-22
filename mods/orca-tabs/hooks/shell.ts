const IN_CODE = /\\[\s\S]|\$?\(\((?:[^()\n]|\([^()\n]*\))*\)\)|\$\(|<<<|<<-?[ \t]*\\?(['"]?)(\w+)\1|(?<![^\s;&|()])#[^\n]*|'[^']*'|[\s\S]/y
const IN_QUOTES = /\\[\s\S]|\$\(\((?:[^()\n]|\([^()\n]*\))*\)\)|\$\(|`(?:\\.|[^`\\])*`|[\s\S]/y

const pastBody = (command: string, from: number, mark: string): number => {
  const end = new RegExp(`^\\t*${mark}$`, 'gm')
  end.lastIndex = from
  return end.test(command) ? end.lastIndex + 1 : command.length
}

export const codeIn = (command: string): string => {
  const open: ('"' | '(')[] = []
  let marks: string[] = []
  let code = ''
  let at = 0
  while (at < command.length) {
    const isQuoted = open.at(-1) === '"'
    const reader = isQuoted ? IN_QUOTES : IN_CODE
    reader.lastIndex = at
    const [token = '', , mark] = reader.exec(command) ?? []
    at = reader.lastIndex
    if (token === '$(' || (!isQuoted && token === '(')) {
      open.push('(')
      code += token
    } else if (isQuoted) {
      if (token === '"') open.pop()
      else if (token.startsWith('`')) code += token
    } else if (token === '"') {
      open.push('"')
      code += '""'
    } else if (token === '\\\n') {
      code += ' '
    } else if (token.startsWith("'") || token.startsWith('#')) {
      code += '""'
    } else {
      if (token === ')') open.pop()
      if (mark) marks.push(mark)
      code += token
      if (token === '\n') {
        for (const body of marks) at = pastBody(command, at, body)
        marks = []
      }
    }
  }
  return code
}
