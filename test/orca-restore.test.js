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
const HOME_TERMINAL = { handle: HOME_TAB, tabId: 'tab_home', leafId: 'leaf', connected: true }

const FAKE = `#!${process.execPath}
const fs = require('node:fs')
const path = require('node:path')
const name = path.basename(process.argv[1])
const args = process.argv.slice(2)
const world = JSON.parse(fs.readFileSync(process.env.WORLD, 'utf8'))
const save = () => fs.writeFileSync(process.env.WORLD, JSON.stringify(world))
if (name === 'ps') {
  if (world.psFails) {
    console.error('ps: denied')
    process.exit(1)
  }
  console.log(world.processes.join('\\n'))
  process.exit(0)
}
if (world.garbage) {
  process[world.garbage].write(world.garbage + ' only: Orca crashed\\n')
  process.exit(1)
}
fs.appendFileSync(process.env.CALLS, JSON.stringify(args.filter(arg => arg !== '--json')) + '\\n')
const reply = result => console.log(JSON.stringify({ ok: true, result }))
const refuse = (message, status = 1) => {
  console.log(JSON.stringify({ ok: false, error: { message } }))
  process.exitCode = status
}
const command = args[1]
const handle = args[args.indexOf('--terminal') + 1]
if ((world.refuse || []).includes(command + ':' + (args[0] === 'worktree' ? 'worktree' : handle))) refuse('refused ' + command)
else if (args[0] === 'worktree') reply({ worktrees: world.worktrees || [], truncated: Boolean(world.worktreesTruncated) })
else if (command === 'list') {
  const terminals = world.terminals.filter(candidate => !(candidate.closes && candidate.connected))
  reply({ terminals, truncated: Boolean(world.truncated) })
}
else {
  const target = world.terminals.find(candidate => candidate.handle === handle)
  if (command === 'wait' && target.crashes) {
    world.processes = []
    save()
  }
  if (command === 'wait' && (target.menu || target.busy || target.stuck)) return refuse('timeout', 0)
  if (command === 'wait') return reply({ wait: { satisfied: !target.blocked } })
  if (command === 'read') {
    const unrendered = target.unrendered > 0
    if (unrendered) {
      target.unrendered -= 1
      save()
    }
    const rule = '─'.repeat(40)
    const composer = [...(target.transcript || []), rule, '❯', rule]
    const menu = [rule, '❯ 1. Resume from summary (instant, recommended)', 'Enter to confirm · Esc to cancel']
    const footer = target.busy ? '  bypass permissions on · ' + (target.busy === true ? 'esc to interrupt' : target.busy) : '  bypass permissions on'
    const dialog = [rule, 'Do you trust this folder?', 'Enter to confirm · Esc to cancel']
    const screen = target.menu ? menu : target.dialog ? dialog : [...composer, footer, ...(target.below || [])]
    return reply({ terminal: { tail: target.bare || screen, source: unrendered ? 'screen-unavailable' : 'screen' } })
  }
  if (command === 'send' && target.refusesInput) {
    console.log(JSON.stringify({ ok: true, result: { send: { accepted: false, refusedReason: target.refusesInput } } }))
    process.exit(1)
  }
  if (command === 'send' && target.menu && !args.includes('--text')) {
    target.menu = Boolean(target.sticky)
    target.busy = Boolean(target.summarizes)
    save()
  }
  if (command === 'switch') {
    const terminal = world.terminals.find(candidate => candidate.handle === handle)
    if (terminal && !terminal.connected) {
      const alongside = world.terminals.filter(candidate => (terminal.wakes || []).includes(candidate.handle))
      for (const woken of [terminal, ...alongside]) {
        woken.connected = !woken.detached
        woken.handle += '_awake'
        if (woken.resumes) world.processes.push(woken.resumes)
      }
      save()
    }
  }
  reply(command === 'send' ? { send: { accepted: true } } : {})
}
`

const asleep = (
  name,
  { state = 'done', updatedAt = 1, agent = 'claude', resumes, sessionId = `sid-${name}`, cwd = `/work/${name}`, transcriptPath, ...rest } = {}
) => ({
  session: {
    agent,
    state,
    updatedAt,
    terminalTitle: `${name} title`,
    providerSession: { id: sessionId, cwd, transcriptPath },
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

const SECTION = 'sleepingAgentSessionsByPaneKey'

const writeDatabase = (file, panes, { asParts, empty, noSection }) => {
  const database = new DatabaseSync(file)
  database.exec('CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY, payload TEXT, revision INTEGER)')
  database.exec('CREATE TABLE profile_state_document_parts (domain TEXT, part_key TEXT, payload TEXT)')
  database.exec('CREATE TABLE profile_state_document_parts_meta (domain TEXT PRIMARY KEY, legacy_revision INTEGER)')
  if (empty) return database.close()
  database.prepare('INSERT INTO profile_state_documents VALUES (?, ?, ?)').run('settings', '{}', 1)
  database.prepare('INSERT INTO profile_state_document_parts_meta VALUES (?, ?)').run('settings', 1)
  const elsewhere = JSON.stringify([SECTION, paneOf(asleep('stale'))])
  database.prepare('INSERT INTO profile_state_document_parts VALUES (?, ?, ?)').run('settings', elsewhere, JSON.stringify(asleep('stale').session))
  const sessions = Object.fromEntries(panes.map(pane => [paneOf(pane), pane.session]))
  const stale = { [paneOf(asleep('stale'))]: asleep('stale').session }
  database
    .prepare('INSERT INTO profile_state_documents VALUES (?, ?, ?)')
    .run('workspaceSession', JSON.stringify(noSection ? {} : { [SECTION]: asParts ? stale : sessions }), 7)
  database.prepare('INSERT INTO profile_state_document_parts_meta VALUES (?, ?)').run('workspaceSession', asParts ? 7 : 6)
  const insert = database.prepare('INSERT INTO profile_state_document_parts VALUES (?, ?, ?)')
  const parts = Object.entries(asParts ? sessions : stale)
  for (const [paneKey, session] of parts) insert.run('workspaceSession', JSON.stringify([SECTION, paneKey]), JSON.stringify(session))
  if (parts.length === 0) insert.run('workspaceSession', JSON.stringify([SECTION]), '{}')
  insert.run('workspaceSession', JSON.stringify(['activeFileIdByWorktree']), '{}')
  insert.run('workspaceSession', JSON.stringify(['terminalLayoutsByTabId', 'tab_one']), '{}')
  database.close()
}

const restore = (t, panes, { args = [], processes = [], asParts = true, empty = false, noSection = false, lock, world = {}, env = {} } = {}) => {
  const dir = tempDir('orca-restore-')
  t.after(() => fs.rmSync(dir, { recursive: true }))
  for (const name of ['orca', 'ps']) fs.writeFileSync(path.join(dir, name), FAKE, { mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'orca-profile-index.json'), JSON.stringify({ activeProfileId: 'mine' }))
  fs.mkdirSync(path.join(dir, 'profiles', 'mine'), { recursive: true })
  writeDatabase(path.join(dir, 'profiles', 'mine', 'profile-state.db'), panes, { asParts, empty, noSection })
  const lockFile = path.join(dir, 'orca-restore.lock')
  if (lock === 'broken') fs.writeFileSync(lockFile, 'not a database '.repeat(100))
  if (lock === 'held') {
    const holder = new DatabaseSync(lockFile)
    holder.exec('BEGIN EXCLUSIVE')
    t.after(() => holder.close())
  }
  const worldFile = path.join(dir, 'world.json')
  const calls = path.join(dir, 'calls')
  const tabs = [...panes, asleep('stale')].filter(pane => !pane.closed).map(pane => pane.terminal)
  const terminals = [...tabs, HOME_TERMINAL]
  fs.writeFileSync(worldFile, JSON.stringify({ terminals, processes, ...world }))
  fs.writeFileSync(calls, '')
  const result = spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      ORCA_USER_DATA_PATH: dir,
      ORCA_PANE_KEY: paneOf({ terminal: HOME_TERMINAL }),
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

const named = (name, { displayName, title, terminalTitle, ...options } = {}) => {
  const pane = asleep(name, { state: 'working', ...options })
  Object.assign(pane.terminal, { worktreeId: `repo::/work/${name}`, title })
  if (terminalTitle) pane.session.terminalTitle = terminalTitle
  return { pane, worktree: { id: pane.terminal.worktreeId, displayName } }
}

const restoreNamed = (t, chats, options = {}) =>
  restore(t, chats.map(({ pane }) => pane), { ...options, world: { worktrees: chats.map(({ worktree }) => worktree), ...options.world } })

for (const [where, names] of Object.entries({
  'its workspace name': { displayName: 'hold: credits' },
  'its workspace name in capitals': { displayName: 'HOLD credits' },
  'its tab title': { title: 'hold-credits' },
  'the title it slept with': { terminalTitle: '✳ hold credits' }
})) {
  test(`a chat on hold by ${where} stays asleep while the rest wake`, t => {
    const { status, stdout, opened, told } = restoreNamed(t, [named('held', names), named('free', { displayName: 'free' })])
    assert.equal(status, 0)
    assert.deepEqual(opened, ['term_free', HOME_TAB])
    assert.deepEqual(told, ['term_free_awake'])
    assert.match(stdout, /^on hold {4}claude mid-turn {2}held/m)
    assert.match(stdout, /^1 of 1 restored$/m)
  })
}

for (const displayName of ['on-hold-music', 'holdings', 'holdé', 'hold2', 'hold_music', '_hold', '3 hold', '保留 hold', 'threshold: 3', undefined]) {
  test(`a workspace named ${displayName} is not on hold`, t => {
    assert.deepEqual(restoreNamed(t, [named('free', { displayName })]).opened, ['term_free', HOME_TAB])
  })
}

test('with nothing asleep it says so, not that chats are on hold', t => {
  const { status, stdout, opened } = restore(t, [])
  assert.equal(status, 0)
  assert.deepEqual(opened, [])
  assert.match(stdout, /no agent tab is asleep/)
})

test('when every sleeping chat is on hold no tab is touched', t => {
  const { status, stdout, opened } = restoreNamed(t, [named('held', { displayName: 'hold: credits' })])
  assert.equal(status, 0)
  assert.deepEqual(opened, [])
  assert.match(stdout, /every sleeping chat is on hold/)
})

test('--dry-run says which chats are on hold', t => {
  const chats = [named('held', { displayName: 'hold: credits' }), named('free')]
  const { stdout, opened } = restoreNamed(t, chats, { args: ['--dry-run'] })
  assert.deepEqual(opened, [])
  assert.match(stdout, /^on hold {4}claude mid-turn {2}held/m)
  assert.match(stdout, /^claude mid-turn {2}free/m)
})

for (const [what, world] of Object.entries({ truncated: { worktreesTruncated: true }, refused: { refuse: ['list:worktree'] } })) {
  test(`a ${what} workspace list restores nothing, since a chat on hold could be in it`, t => {
    const { status, opened } = restoreNamed(t, [named('free')], { world })
    assert.equal(status, 1)
    assert.deepEqual(opened, [])
  })
}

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
  assert.match(stderr, /resume it by hand: cd '\/work\/shell' && claude --resume 'sid-shell'/)
})

test('a chat that cannot be told to continue fails the run and the next one is still told', t => {
  const panes = [asleep('one', { state: 'working' }), asleep('two', { state: 'working', updatedAt: 2 })]
  const { status, stderr, told, opened } = restore(t, panes, { world: { refuse: ['send:term_one_awake'] } })
  assert.equal(status, 1)
  assert.deepEqual(told, ['term_one_awake', 'term_two_awake'])
  assert.match(stderr, /one title: woke, but orca terminal send .* failed: refused send\n/)
  assert.equal(opened.at(-1), HOME_TAB)
})

test('outside an Orca tab nothing is switched back to', t => {
  const { status, stderr, opened } = restore(t, [asleep('one')], { env: { ORCA_PANE_KEY: '' } })
  assert.equal(status, 0)
  assert.equal(stderr, '')
  assert.deepEqual(opened, ['term_one'])
})

test('a truncated terminal list restores nothing', t => {
  const { status, stderr, opened } = restore(t, [asleep('one')], { world: { truncated: true } })
  assert.equal(status, 1)
  assert.match(stderr, /truncated the terminal list/)
  assert.deepEqual(opened, [])
})

for (const timeout of ['0', 'soon', 'Infinity']) {
  test(`--timeout ${timeout} is refused before any tab opens`, t => {
    const { status, stderr, opened } = restore(t, [asleep('one')], { args: ['--timeout', timeout] })
    assert.equal(status, 1)
    assert.match(stderr, /--timeout must be a positive number/)
    assert.deepEqual(opened, [])
  })
}

test('no sleeping chat stored as an empty split map is nothing to restore', t => {
  const { status, stdout, opened } = restore(t, [])
  assert.equal(status, 0)
  assert.match(stdout, /Nothing to restore/)
  assert.deepEqual(opened, [])
})

test('a profile with no session document is nothing to restore', t => {
  const { status, stdout } = restore(t, [], { empty: true })
  assert.equal(status, 0)
  assert.match(stdout, /Nothing to restore/)
})

test('a chat on an SSH host is left alone', t => {
  const { opened } = restore(t, [asleep('far', { connectionId: 'ssh-1' }), asleep('near', { connectionId: null })])
  assert.deepEqual(opened, ['term_near', HOME_TAB])
})

const RESUMED_BY = {
  codebuddy: 'codebuddy --resume sid-one',
  copilot: 'copilot --resume=sid-one',
  codex: 'codex resume sid-one',
  antigravity: 'agy --conversation=sid-one',
  opencode: 'opencode --session sid-one',
  kiro: 'kiro-cli --resume-id sid-one',
  'claude, short flag': 'claude -r sid-one',
  'claude, started with its id': 'claude --session-id sid-one',
  pi: 'pi --session /t/one.jsonl',
  omp: "omp --resume '/t/one.jsonl'"
}

for (const [agent, command] of Object.entries(RESUMED_BY)) {
  test(`a running ${command} is not opened again`, t => {
    const pane = asleep('one', { agent, transcriptPath: '/t/one.jsonl' })
    const { stdout, opened } = restore(t, [pane], { processes: [command] })
    assert.match(stdout, /Nothing to restore/)
    assert.deepEqual(opened, [])
  })
}

test('a fork of a sleeping chat does not count as the chat running', t => {
  const processes = ['claude --resume sid-one --model opus --fork-session']
  const { opened } = restore(t, [asleep('one')], { processes })
  assert.deepEqual(opened, ['term_one', HOME_TAB])
})

test('screen text the chat only quotes is not read as the menu or as busy', t => {
  const transcript = ['Resume from summary', 'Enter to confirm · esc to interrupt']
  const pane = withTerminal(asleep('one', { state: 'working' }), { transcript })
  const { status, told, answered } = restore(t, [pane])
  assert.equal(status, 0)
  assert.deepEqual(answered, [])
  assert.deepEqual(told, ['term_one_awake'])
})

test('a cut-off chat still summarizing after the menu is told to continue', t => {
  const pane = withTerminal(asleep('one', { state: 'working' }), { menu: true, summarizes: true })
  const { status, told } = restore(t, [pane])
  assert.equal(status, 0)
  assert.deepEqual(told, ['term_one_awake'])
})

for (const state of ['working', 'done']) {
  test(`nothing is typed into a dialog of a ${state} chat`, t => {
    const { status, stderr, told, answered } = restore(t, [withTerminal(asleep('one', { state }), { dialog: true })])
    assert.equal(status, state === 'working' ? 1 : 0)
    assert.deepEqual([told, answered], [[], []])
    assert.equal(/waiting on a dialog/.test(stderr), state === 'working')
  })
}

test('nothing is typed into a tab whose agent exited after waking', t => {
  const { status, stderr, told } = restore(t, [withTerminal(asleep('one', { state: 'working' }), { crashes: true })])
  assert.equal(status, 1)
  assert.deepEqual(told, [])
  assert.match(stderr, /woke, but its agent exited/)
})

test('a second run at the same time opens nothing', t => {
  const { status, stderr, opened } = restore(t, [asleep('one')], { lock: 'held' })
  assert.equal(status, 1)
  assert.match(stderr, /another orca-restore is running/)
  assert.deepEqual(opened, [])
})

test('--dry-run works while another run holds the lock', t => {
  const { status, stdout } = restore(t, [asleep('one')], { args: ['-n'], lock: 'held' })
  assert.equal(status, 0)
  assert.match(stdout, /one title/)
})

test('a failing ps is reported', t => {
  const { status, stderr, opened } = restore(t, [asleep('one')], { world: { psFails: true } })
  assert.equal(status, 1)
  assert.match(stderr, /ps failed: ps: denied/)
  assert.deepEqual(opened, [])
})

test('the command printed for a chat with no recorded cwd uses its worktree and survives a quote', t => {
  const pane = withTerminal(asleep('one', { cwd: '', resumes: '' }), { worktreePath: "/work/it's" })
  const { stderr } = restore(t, [pane], { args: ['--timeout', '1'] })
  assert.match(stderr, /cd '\/work\/it'\\''s' && claude --resume 'sid-one'/)
})

test('another agent that does not come back is named with its session id', t => {
  const { stderr } = restore(t, [asleep('one', { agent: 'codex', resumes: '' })], { args: ['--timeout', '1'] })
  assert.match(stderr, /resume it by hand: codex session sid-one/)
})

test('a session document with no sleeping section is nothing to restore', t => {
  const { status, stdout } = restore(t, [], { asParts: false, noSection: true })
  assert.equal(status, 0)
  assert.match(stdout, /Nothing to restore/)
})

test('ORCA_CLI_COMMAND names the CLI to run, and a missing one is named', t => {
  const { status, stderr } = restore(t, [asleep('one')], { env: { ORCA_CLI_COMMAND: 'no-such-orca' } })
  assert.equal(status, 1)
  assert.match(stderr, /no-such-orca is not installed/)
})

test('a CLI that cannot be executed is reported', t => {
  const { status, stderr } = restore(t, [asleep('one')], { env: { ORCA_CLI_COMMAND: __filename } })
  assert.equal(status, 1)
  assert.match(stderr, /EACCES/)
})

test('a chat woken along with another tab is not opened twice', t => {
  const other = asleep('one', { updatedAt: 1 })
  const first = withTerminal(asleep('two', { state: 'working', updatedAt: 2 }), { wakes: ['term_one'] })
  const { status, opened, told } = restore(t, [other, first])
  assert.equal(status, 0)
  assert.deepEqual(opened, ['term_two', HOME_TAB])
  assert.deepEqual(told, ['term_two_awake'])
})

test('two cut-off chats woken by one switch are both told to continue', t => {
  const first = withTerminal(asleep('one', { state: 'working', updatedAt: 1 }), { wakes: ['term_two'] })
  const { opened, told } = restore(t, [first, asleep('two', { state: 'working', updatedAt: 2 })])
  assert.deepEqual(opened, ['term_one', HOME_TAB])
  assert.deepEqual(told, ['term_one_awake', 'term_two_awake'])
})

for (const [how, flags] of Object.entries({ closed: { closes: true }, 'left disconnected': { detached: true } })) {
  test(`a tab ${how} after its agent started is reported`, t => {
    const { status, stderr, told } = restore(t, [withTerminal(asleep('one', { state: 'working' }), flags)])
    assert.equal(status, 1)
    assert.deepEqual(told, [])
    assert.match(stderr, /woke, but its tab closed/)
  })
}

test('the listed title falls back to the tab title, is cut short, and may be missing', t => {
  const fromTab = withTerminal(asleep('tab', { terminalTitle: '', updatedAt: 1 }), { title: 'from the tab' })
  const long = asleep('long', { terminalTitle: 'x'.repeat(80), updatedAt: 2 })
  const bare = asleep('bare', { terminalTitle: undefined, updatedAt: 3 })
  const { stdout } = restore(t, [fromTab, long, bare], { args: ['-n'] })
  assert.equal(stdout, `claude done  tab  from the tab\nclaude done  long  ${'x'.repeat(60)}\nclaude done  bare\n`)
})

test('a flag or a word that only ends like a resume flag does not count as running', t => {
  const processes = ['tool --color-r sid-one', 'tool noresume sid-one', 'tool --resumesid-one']
  const { opened } = restore(t, [asleep('one')], { processes })
  assert.deepEqual(opened, ['term_one', HOME_TAB])
})

const BUSY_SCREENS = {
  'with a tree drawn under the footer': { busy: true, below: ['  └── agent'] },
  'that capitalizes the key': { busy: 'Esc to interrupt' }
}

for (const [screen, flags] of Object.entries(BUSY_SCREENS)) {
  test(`a busy screen ${screen} is left alone`, t => {
    const { status, told } = restore(t, [withTerminal(asleep('one', { state: 'working' }), flags)])
    assert.equal(status, 0)
    assert.deepEqual(told, [])
  })
}

test('the menu label without its confirm line is not answered', t => {
  const bare = ['Resume from summary', '❯']
  const { told, answered } = restore(t, [withTerminal(asleep('one', { state: 'working' }), { bare })])
  assert.deepEqual(answered, [])
  assert.deepEqual(told, ['term_one_awake'])
})

test('a fork running beside the chat does not hide that the chat is running', t => {
  const processes = ['claude --resume sid-one', 'claude --resume sid-two --fork-session']
  const { stdout, opened } = restore(t, [asleep('one')], { processes })
  assert.match(stdout, /Nothing to restore/)
  assert.deepEqual(opened, [])
})

for (const stream of ['stdout', 'stderr']) {
  test(`a CLI that answers with no JSON on ${stream} is reported with what it said`, t => {
    const { status, stderr } = restore(t, [asleep('one')], { world: { garbage: stream } })
    assert.equal(status, 1)
    assert.match(stderr, new RegExp(`failed: ${stream} only: Orca crashed\\n$`))
  })
}

test('a lock file that cannot be read is not reported as another run', t => {
  const { status, stderr, opened } = restore(t, [asleep('one')], { lock: 'broken' })
  assert.equal(status, 1)
  assert.match(stderr, /not a database/)
  assert.deepEqual(opened, [])
})

test('failing to return to your tab is reported and the count still printed', t => {
  const { status, stdout, stderr } = restore(t, [asleep('one')], { world: { refuse: [`switch:${HOME_TAB}`] } })
  assert.equal(status, 0)
  assert.match(stderr, /could not return to your tab/)
  assert.match(stdout, /1 of 1 restored/)
})

for (const flag of ['--help', '-h']) {
  test(`${flag} prints the usage and opens nothing`, t => {
    const { status, stdout, made } = restore(t, [asleep('one')], { args: [flag] })
    assert.equal(status, 0)
    assert.match(stdout, /^Usage: orca-restore/)
    assert.deepEqual(made, [])
  })
}

test('Orca is looked for in Application Support unless told otherwise', t => {
  const { status, stderr } = restore(t, [], { args: ['-n'], env: { ORCA_USER_DATA_PATH: '', HOME: '/nowhere' } })
  assert.equal(status, 1)
  assert.match(stderr, /'\/nowhere\/Library\/Application Support\/orca\/orca-profile-index\.json'/)
})

test('scrollback returned in place of a screen is not acted on', t => {
  const pane = withTerminal(asleep('one', { state: 'working' }), { unrendered: 999, menu: true })
  const { status, stderr, told, answered } = restore(t, [pane], { args: ['--timeout', '1'] })
  assert.equal(status, 1)
  assert.deepEqual([told, answered], [[], []])
  assert.match(stderr, /its prompt was not ready/)
})

test('nothing is typed into a pane Orca reports as blocked', t => {
  const pane = withTerminal(asleep('one', { state: 'working' }), { blocked: true })
  const { status, stderr, told } = restore(t, [pane], { args: ['--timeout', '1'] })
  assert.equal(status, 1)
  assert.deepEqual(told, [])
  assert.match(stderr, /its prompt was not ready/)
})

test('a resume menu that stays on screen gets one Enter', t => {
  const pane = withTerminal(asleep('one', { state: 'working' }), { menu: true, sticky: true })
  const { status, told, answered } = restore(t, [pane], { args: ['--timeout', '1'] })
  assert.equal(status, 1)
  assert.deepEqual(answered, ['term_one_awake'])
  assert.deepEqual(told, [])
})

test('an unrendered screen is read again until it renders', t => {
  const pane = withTerminal(asleep('one', { state: 'working' }), { unrendered: 2 })
  const { status, made, told } = restore(t, [pane])
  assert.equal(status, 0)
  assert.deepEqual(told, ['term_one_awake'])
  assert.equal(made.filter(call => call[1] === 'read').length, 3)
})

test('a screen that never renders is read at a pace, and nothing is typed', t => {
  const pane = withTerminal(asleep('one', { state: 'working' }), { unrendered: 999 })
  const { made, told } = restore(t, [pane], { args: ['--timeout', '1'] })
  assert.deepEqual(told, [])
  assert.ok(made.filter(call => call[1] === 'read').length <= 5)
})

test('a prompt Orca refuses is not reported as continued', t => {
  const pane = withTerminal(asleep('one', { state: 'working' }), { refusesInput: 'agent_prompt_blocked' })
  const { status, stdout, stderr } = restore(t, [pane])
  assert.equal(status, 1)
  assert.doesNotMatch(stdout, /continued/)
  assert.match(stderr, /Orca refused the input: agent_prompt_blocked/)
})

test('no Enter is sent at a menu left behind by an agent that exited', t => {
  const pane = withTerminal(asleep('one', { state: 'working' }), { menu: true, crashes: true })
  const { status, stderr, answered } = restore(t, [pane])
  assert.equal(status, 1)
  assert.deepEqual(answered, [])
  assert.match(stderr, /its agent exited/)
})

const NOT_THE_CHAT = {
  'a fork with the flag first': 'claude --fork-session --resume sid-one',
  'a longer transcript path': 'pi --session /t/one.jsonl.backup'
}

for (const [what, command] of Object.entries(NOT_THE_CHAT)) {
  test(`${what} does not count as the chat running`, t => {
    const pane = asleep('one', { transcriptPath: '/t/one.jsonl', resumes: 'claude --resume sid-one' })
    const { opened } = restore(t, [pane], { processes: [command] })
    assert.deepEqual(opened, ['term_one', HOME_TAB])
  })
}
