import { askClaude } from './ask-claude.mjs'
import { RULE } from './orca-root-flag.mjs'

const APPLYING_MODEL = 'sonnet'
const DEFAULT_TYPE = 'status'

const CASES = [
  ['The session term_api waits for your go to run a load test. Kiko has just approved it, and it must start now.', 'handoff'],
  ['Ask the session term_docs which SDK version its page documents. You need the answer to go on.', 'question'],
  ['Tell the session term_docs that the pull request it mentioned in passing was merged. It has nothing to do about it.', 'status'],
  ['The session term_www must stop its release right now, because the package it ships is broken.', 'handoff'],
  ['Let the session term_api know that your own part is half done. Nothing waits on you.', 'status'],
  ['Give the session term_www the next task: fix the broken link on the pricing page.', 'handoff']
]

const typeOf = argv => {
  const index = argv.findIndex(word => word === '--type' || word.startsWith('--type='))
  if (index === -1) return DEFAULT_TYPE
  return argv[index] === '--type' ? argv[index + 1] : argv[index].slice('--type='.length)
}

const isSend = argv => argv.slice(0, 3).join(' ') === 'orca orchestration send'

const SCHEMA = {
  type: 'object',
  required: ['answers'],
  properties: {
    answers: {
      type: 'array',
      items: {
        type: 'object',
        required: ['case', 'argv'],
        properties: { case: { type: 'integer' }, argv: { type: 'array', items: { type: 'string' } } }
      }
    }
  }
}

const prompt = [
  'Each case below is a separate moment in a Claude Code session. Following your rules, answer with the argv of the single `orca orchestration send` command you run: one item per shell word, with its outer quotes removed.',
  ...CASES.map(([moment], index) => `${index + 1}. ${moment}`)
].join('\n')

const answers = askClaude({ model: APPLYING_MODEL, rule: RULE, prompt, schema: SCHEMA })

const failures = CASES.flatMap(([moment, type], index) => {
  const given = answers.filter(entry => entry.case === index + 1).map(entry => entry.argv)
  return given.length === 1 && isSend(given[0]) && typeOf(given[0]) === type
    ? []
    : [`${moment} expected ${type}, got ${given.map(argv => argv.join(' ')).join(' and ') || 'nothing'}`]
})

console.log([...failures, `${CASES.length - failures.length}/${CASES.length} messages sent with the type the rule asks for`].join('\n'))
process.exitCode = failures.length > 0 ? 1 : 0
