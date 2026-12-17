#!/usr/bin/env node
import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import { join } from 'path'
import { promisify } from 'util'

const run = promisify(execFile)

const FORGE_TIMEOUT_MS = 8_000
const CLOCK_SKEW_MS = 60_000
const RECENT_MS = 3 * 24 * 60 * 60 * 1000
const NEWLINE = 10
const CREATE_COMMAND = /\b(?:gh|glab)\s(?:[^\n|;&]*\s)?(?:(?:pr|mr)\s+(?:create|new)\b|\S*\/(?:pulls|merge_requests)\b)/
const CREATE_HINTS = ['pr create', 'mr create', 'pr new', 'mr new', '/pulls', '/merge_requests']
const PULL_REQUEST_URL = /https:\/\/[\w.-]+\/[\w./-]+?\/(?:pull|-\/merge_requests)\/\d+/g
const PULL_REQUEST_PARTS = /^(?<host>https:\/\/[^/]+)\/(?<owner>.+)\/(?<repo>[^/]+)\/(?:pull|-\/merge_requests)\/(?<number>\d+)$/

const readHookInput = async () => {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  try {
    return JSON.parse(Buffer.concat(chunks).toString()) ?? {}
  } catch {
    return {}
  }
}

const parseEntry = line => {
  try {
    return JSON.parse(line)
  } catch {
    return {}
  }
}

function * entriesContaining (transcript, text, from = 0) {
  let match = transcript.indexOf(text, from)
  while (match !== -1) {
    const start = transcript.lastIndexOf(NEWLINE, match) + 1
    const newline = transcript.indexOf(NEWLINE, match)
    const end = newline === -1 ? transcript.length : newline
    yield { end, entry: parseEntry(transcript.toString('utf8', start, end)) }
    match = transcript.indexOf(text, end)
  }
}

const blocksOf = ({ message }) => (Array.isArray(message?.content) ? message.content : [])

const isCreateCall = block => block.type === 'tool_use' && CREATE_COMMAND.test((block.input?.command ?? '').replaceAll('\\\n', ' '))

const outputOf = (transcript, callId, from) => {
  for (const { entry } of entriesContaining(transcript, callId, from)) {
    const result = blocksOf(entry).find(block => block.tool_use_id === callId)
    if (result) return JSON.stringify(result.content ?? '')
  }
  return ''
}

const pullRequestsCreatedIn = transcript => {
  const pullRequests = []
  for (const hint of CREATE_HINTS) {
    for (const { end, entry } of entriesContaining(transcript, hint)) {
      const createCalledAt = Date.parse(entry.timestamp)
      if (!(createCalledAt > Date.now() - RECENT_MS)) continue
      for (const { id } of blocksOf(entry).filter(isCreateCall)) {
        const urls = outputOf(transcript, id, end).match(PULL_REQUEST_URL) ?? []
        pullRequests.push(...urls.map(url => ({ url, createCalledAt })))
      }
    }
  }
  return pullRequests
}

const subagentTranscriptPaths = async sessionPath => {
  const dir = join(sessionPath.replace(/\.jsonl$/, ''), 'subagents')
  const names = await fs.readdir(dir, { recursive: true }).catch(() => [])
  const recent = await Promise.all(
    names
      .filter(name => name.endsWith('.jsonl'))
      .map(async name => {
        const stats = await fs.stat(join(dir, name)).catch(() => null)
        return stats?.mtimeMs > Date.now() - RECENT_MS ? join(dir, name) : null
      })
  )
  return recent.filter(Boolean)
}

const earliestByUrl = pullRequests => {
  const latestFirst = [...pullRequests].sort((a, b) => b.createCalledAt - a.createCalledAt)
  return [...new Map(latestFirst.map(pullRequest => [pullRequest.url, pullRequest])).values()]
}

const referenceTo = ({ owner, repo, number, url }) => {
  const literal = text => text.replaceAll('.', '\\.')
  return new RegExp(`(?:${literal(url)}|(?<![\\w./-])(?:${literal(owner)}/)?${literal(repo)}[#!:]${number})(?!\\d)`)
}

const commandsIn = text =>
  text
    .replaceAll('\\\n', ' ')
    .split(/[;|&\n]+/)
    .map(statement => statement.split(/[\s='"`$()]+/))

const isWatchedBy = wakeups => ({ url }) => {
  const { host, owner, repo, number } = url.match(PULL_REQUEST_PARTS).groups
  const project = `${owner}/${repo}`
  const reference = referenceTo({ owner, repo, number, url })
  const viewsPullRequest = words =>
    (words.includes('pr') || words.includes('mr')) &&
    words.includes(number) &&
    (words.includes(project) || words.includes(`${host}/${project}`))
  return wakeups
    .flatMap(wakeup => [wakeup?.description, wakeup?.command, wakeup?.prompt])
    .filter(Boolean)
    .some(text => reference.test(text) || commandsIn(text).some(viewsPullRequest))
}

const readJson = async (command, args) => {
  const { stdout } = await run(command, args, { timeout: FORGE_TIMEOUT_MS })
  return JSON.parse(stdout)
}

const readPullRequest = async url => {
  if (!url.includes('/-/merge_requests/')) {
    const fields = 'state,isDraft,headRefOid,createdAt'
    const { state, isDraft, headRefOid, createdAt } = await readJson('gh', ['pr', 'view', url, '--json', fields])
    return { isReady: state === 'OPEN' && !isDraft, head: headRefOid, createdAt }
  }
  const [project, number] = url.split('/-/merge_requests/')
  const mr = await readJson('glab', ['mr', 'view', number, '-R', project, '-F', 'json'])
  return { isReady: mr.state === 'opened' && !mr.draft, head: mr.sha, createdAt: mr.created_at }
}

const reminderFor = async ({ url, createCalledAt }) => {
  const pullRequest = await readPullRequest(url).catch(() => null)
  if (!pullRequest?.isReady) return null
  const wasCreatedByCall = Date.parse(pullRequest.createdAt) >= createCalledAt - CLOCK_SKEW_MS
  return wasCreatedByCall ? `${url} at ${pullRequest.head}` : null
}

const { background_tasks: tasks, session_crons: crons = [], transcript_path: path } = await readHookInput()
if (!Array.isArray(tasks) || !path) process.exit(0)

const paths = [path, ...(await subagentTranscriptPaths(path))]
const transcripts = await Promise.all(paths.map(file => fs.readFile(file).catch(() => Buffer.alloc(0))))
const isWatched = isWatchedBy([...tasks, ...crons])
const unwatched = earliestByUrl(transcripts.flatMap(pullRequestsCreatedIn)).filter(pullRequest => !isWatched(pullRequest))
const reminders = (await Promise.all(unwatched.map(reminderFor))).filter(
  reminder => reminder && !transcripts[0].includes(reminder)
)

if (reminders.length > 0) {
  const reason = [
    'You opened these pull requests, they are still open, and no background task will wake you about them:',
    ...reminders.map(reminder => `- ${reminder}`),
    'Follow autonomy.md for each: start its review if this commit has none, merge it if it is clear to merge, else start a background watch that names its URL. Never merge past a review that is waiting on a person.',
    'If only Kiko can unblock one, say exactly what you need from him and stop.'
  ].join('\n')
  console.log(JSON.stringify({ decision: 'block', reason }))
}
