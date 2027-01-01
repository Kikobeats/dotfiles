'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { tempDir } = require('../skills/temp-dir.mjs')

const BIN = path.join(__dirname, '..', 'bin', 'orca-restore')
const HOME_TAB = 'term_home'

const FAKE = `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const name = path.basename(process.argv[1])
const args = process.argv.slice(2)
const world = JSON.parse(fs.readFileSync(process.env.WORLD, 'utf8'))
const save = () => fs.writeFileSync(process.env.WORLD, JSON.stringify(world))
if (name === 'ps') {
  console.log(world.processes.join('\\n'))
  process.exit(0)
}
fs.appendFileSync(process.env.CALLS, JSON.stringify(args.filter(arg => arg !== '--json')) + '\\n')
const reply = result => console.log(JSON.stringify({ ok: true, result }))
const refuse = message => console.log(JSON.stringify({ ok: false, error: { message } }))
const command = args[1]
const handle = args[args.indexOf('--terminal') + 1]
if ((world.refuse || []).includes(command + ':' + handle)) refuse('refused ' + command)
else if (command === 'list') reply({ terminals: world.terminals, truncated: Boolean(world.truncated) })
else {
  const target = world.terminals.find(candidate => candidate.handle === handle)
  if (command === 'wait' && (target.menu || target.busy || target.stuck)) return refuse('timeout')
  if (command === 'read') {
    const menu = ['❯ 1. Resume from summary (instant, recommended)', 'enter to confirm · esc to cancel']
    return reply({ terminal: { tail: target.menu ? menu : target.busy ? ['esc to interrupt'] : ['❯'] } })
  }
  if (command === 'send' && target.menu && !args.includes('--text')) {
    target.menu = false
    save()
  }
  if (command === 'switch') {
    const terminal = world.terminals.find(candidate => candidate.handle === handle)
    if (terminal && !terminal.connected) {
      terminal.connected = true
      terminal.handle = handle + '_awake'
      if (terminal.resumes) world.processes.push(terminal.resumes)
      save()
    }
  }
  reply({})
}
`

const asleep = (name, { state = 'done', updatedAt = 1, agent = 'claude', resumes, sessionId = `sid-${name}`, ...rest } = {}) => ({
  session: {
    agent,
    state,
    updatedAt,
    terminalTitle: `${name} title`,
    providerSession: { id: sessionId, cwd: `/work/${name}` },
    ...rest
  },
  terminal: {
    handle: `term_${name}`,
    tabId: `tab_${name}`,
    leafId: 'leaf',
    worktreePath: `/work/${name}`,
    connected: false,
    resumes: resumes === undefined ? `claude --resume ${sessionId}` : resumes
  }
})

const paneOf = ({ terminal }) => `${terminal.tabId}:${terminal.leafId}`

const writeDatabase = (file, panes, { asParts }) => {
  const database = new DatabaseSync(file)
  database.exec('CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT)')
  database.exec('CREATE TABLE profile_state_document_parts (domain TEXT, part_key TEXT, payload TEXT)')
  const sessions = Object.fromEntries(panes.map(pane => [paneOf(pane), pane.session]))
  database
    .prepare('INSERT INTO profile_state_documents VALUES (?, ?)')
    .run('workspaceSession', JSON.stringify(asParts ? {} : { sleepingAgentSessionsByPaneKey: sessions }))
  if (asParts) {
    const insert = database.prepare('INSERT INTO profile_state_document_parts VALUES (?, ?, ?)')
    for (const [paneKey, session] of Object.entries(sessions)) {
      insert.run('workspaceSession', JSON.stringify(['sleepingAgentSessionsByPaneKey', paneKey]), JSON.stringify(session))
    }
    insert.run('workspaceSession', JSON.stringify(['activeFileIdByWorktree']), '{}')
  }
  database.close()
}

const restore = (t, panes, { args = [], processes = [], asParts = true, world = {}, env = {} } = {}) => {
  const dir = tempDir('orca-restore-')
  t.after(() => fs.rmSync(dir, { recursive: true }))
  for (const name of ['orca', 'ps']) fs.writeFileSync(path.join(dir, name), FAKE, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'orca-profile-index.json'), JSON.stringify({ activeProfileId: 'mine' }))
  fs.mkdirSync(path.join(dir, 'profiles', 'mine'), { recursive: true })
  writeDatabase(path.join(dir, 'profiles', 'mine', 'profile-state.db'), panes, { asParts })
  const worldFile = path.join(dir, 'world.json')
  const calls = path.join(dir, 'calls')
  const terminals = panes.filter(pane => !pane.closed).map(pane => pane.terminal)
  fs.writeFileSync(worldFile, JSON.stringify({ terminals, processes, ...world }))
  fs.writeFileSync(calls, '')
  const result = spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      ORCA_USER_DATA_PATH: dir,
      ORCA_TERMINAL_HANDLE: HOME_TAB,
      WORLD: worldFile,
      CALLS: calls,
      ...env
    }
  })
  const made = fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  const handleOf = call => call[call.indexOf('--terminal') + 1]
  const opened = made.filter(call => call[1] === 'switch').map(handleOf)
  const sends = made.filter(call => call[1] === 'send')
  const told = sends.filter(call => call.includes('--text')).map(handleOf)
  const answered = sends.filter(call => !call.includes('--text')).map(handleOf)
  return { ...result, made, opened, told, answered }
}

for (const asParts of [true, false]) {
  test(`opens each sleeping agent tab and returns home (${asParts ? 'split' : 'whole'} document)`, t => {
    const { status, stdout, opened, told } = restore(t, [asleep('one'), asleep('two', { updatedAt: 2 })], { asParts })
    assert.equal(status, 0)
    assert.deepEqual(opened, ['term_one', 'term_two', HOME_TAB])
    assert.deepEqual(told, [])
    assert.match(stdout, /woke {7}claude done {2}one {2}one title\n/)
    assert.match(stdout, /2 of 2 restored/)
  })
}

test('only a chat cut off mid-turn is told to continue, after every chat is awake', t => {
  const panes = [
    asleep('done', { updatedAt: 1 }),
    asleep('blocked', { state: 'blocked', updatedAt: 2 }),
    asleep('busy', { state: 'working', updatedAt: 3 })
  ]
  const { status, stdout, opened, told, made } = restore(t, panes)
  assert.equal(status, 0)
  assert.deepEqual(opened, ['term_blocked', 'term_busy', 'term_done', HOME_TAB])
  assert.deepEqual(told, ['term_busy_awake'])
  const order = made.map(call => call[1]).filter(command => ['switch', 'send'].includes(command))
  assert.deepEqual(order, ['switch', 'switch', 'switch', 'send', 'switch'])
  const send = made.find(call => call[1] === 'send')
  assert.match(send[send.indexOf('--text') + 1], /continue where you left off/)
  assert.ok(send.includes('--enter'))
  assert.match(stdout, /continued {2}claude mid-turn {2}busy/)
})

const withTerminal = (pane, flags) => {
  Object.assign(pane.terminal, flags)
  return pane
}

for (const state of ['blocked', 'done', 'working']) {
  test(`the resume menu of a ${state} chat is answered before anything is typed`, t => {
    const { status, answered, told, made } = restore(t, [withTerminal(asleep('one', { state }), { menu: true })])
    assert.equal(status, 0)
    assert.deepEqual(answered, ['term_one_awake'])
    assert.deepEqual(told, state === 'working' ? ['term_one_awake'] : [])
    const sends = made.filter(call => call[1] === 'send').map(call => call.includes('--text'))
    assert.deepEqual(sends, state === 'working' ? [false, true] : [false])
  })
}

test('a chat already working again is left alone', t => {
  const { status, told } = restore(t, [withTerminal(asleep('one', { state: 'working' }), { busy: true })])
  assert.equal(status, 0)
  assert.deepEqual(told, [])
})

test('a chat whose prompt never gets ready is reported and not typed into', t => {
  const pane = withTerminal(asleep('one', { state: 'working' }), { stuck: true })
  const { status, stderr, told, answered } = restore(t, [pane], { args: ['--timeout', '1'] })
  assert.equal(status, 1)
  assert.deepEqual([told, answered], [[], []])
  assert.match(stderr, /woke, but its prompt was not ready within 1s/)
})

test('--no-continue wakes and sends nothing', t => {
  const { opened, told } = restore(t, [asleep('busy', { state: 'working' })], { args: ['--no-continue'] })
  assert.deepEqual(opened, ['term_busy', HOME_TAB])
  assert.deepEqual(told, [])
})

test('--dry-run lists the sleeping chats and touches no tab', t => {
  const { status, stdout, opened } = restore(t, [asleep('busy', { state: 'working' })], { args: ['-n'] })
  assert.equal(status, 0)
  assert.equal(stdout, 'claude mid-turn  busy  busy title\n')
  assert.deepEqual(opened, [])
})

test('a closed tab, an awake tab and a session running elsewhere are left alone', t => {
  const closed = { ...asleep('closed'), closed: true }
  const awake = asleep('awake')
  awake.terminal.connected = true
  const twin = asleep('twin', { sessionId: 'sid-awake' })
  const panes = [closed, awake, twin, asleep('elsewhere')]
  const processes = ["claude --dangerously-skip-permissions --resume 'sid-elsewhere' --plugin-dir /x"]
  const { stdout, opened } = restore(t, panes, { processes })
  assert.deepEqual(opened, [])
  assert.match(stdout, /Nothing to restore/)
})

test('a longer session id that starts the same does not count as running', t => {
  const { opened } = restore(t, [asleep('one')], { processes: ['claude --resume sid-one-two'] })
  assert.deepEqual(opened, ['term_one', HOME_TAB])
})

test('two sleeping tabs of one session open only the latest', t => {
  const panes = [asleep('old', { sessionId: 'same', updatedAt: 1 }), asleep('new', { sessionId: 'same', updatedAt: 2 })]
  const { opened } = restore(t, panes)
  assert.deepEqual(opened, ['term_new', HOME_TAB])
})

for (const resumes of ['codex resume sid-one', 'agy --conversation=sid-one']) {
  test(`recognizes a resumed ${resumes.split(' ')[0]}`, t => {
    const { status, stdout } = restore(t, [asleep('one', { resumes })])
    assert.equal(status, 0)
    assert.match(stdout, /1 of 1 restored/)
  })
}

test('a tab that wakes without its agent is reported with the command that resumes it, and the rest go on', t => {
  const panes = [asleep('shell', { resumes: '', state: 'working' }), asleep('two', { updatedAt: 2 })]
  const { status, stdout, stderr, opened, told } = restore(t, panes, { args: ['--timeout', '1'] })
  assert.equal(status, 1)
  assert.deepEqual(opened, ['term_shell', 'term_two', HOME_TAB])
  assert.deepEqual(told, [])
  assert.match(stdout, /FAILED {5}claude mid-turn {2}shell/)
  assert.match(stdout, /1 of 2 restored/)
  assert.match(stderr, /resume it by hand: cd '\/work\/shell' && claude --resume sid-shell/)
})

test('a chat that cannot be told to continue fails the run and the next one is still told', t => {
  const panes = [asleep('one', { state: 'working' }), asleep('two', { state: 'working', updatedAt: 2 })]
  const { status, stderr, told, opened } = restore(t, panes, { world: { refuse: ['send:term_one_awake'] } })
  assert.equal(status, 1)
  assert.deepEqual(told, ['term_one_awake', 'term_two_awake'])
  assert.match(stderr, /one title: woke, but .*refused send/)
  assert.equal(opened.at(-1), HOME_TAB)
})

test('outside an Orca tab nothing is switched back to', t => {
  const { status, opened } = restore(t, [asleep('one')], { env: { ORCA_TERMINAL_HANDLE: '' } })
  assert.equal(status, 0)
  assert.deepEqual(opened, ['term_one'])
})

test('a truncated terminal list restores nothing', t => {
  const { status, stderr, opened } = restore(t, [asleep('one')], { world: { truncated: true } })
  assert.equal(status, 1)
  assert.match(stderr, /truncated the terminal list/)
  assert.deepEqual(opened, [])
})

for (const timeout of ['0', 'soon']) {
  test(`--timeout ${timeout} is refused before any tab opens`, t => {
    const { status, stderr, opened } = restore(t, [asleep('one')], { args: ['--timeout', timeout] })
    assert.equal(status, 1)
    assert.match(stderr, /--timeout must be a positive number/)
    assert.deepEqual(opened, [])
  })
}
