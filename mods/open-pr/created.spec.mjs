import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const RELATIVE = /^\.\.?\//
const TYPESCRIPT_SUFFIX = '.ts'

registerHooks({
  resolve: (specifier, context, nextResolve) => {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (!RELATIVE.test(specifier) || specifier.endsWith(TYPESCRIPT_SUFFIX)) throw error
      return nextResolve(`${specifier}${TYPESCRIPT_SUFFIX}`, context)
    }
  }
})

const { createCallOf, hasCreateCall } = await import('./hooks/created.ts')

const STALL_BUDGET_MS = 200
const OPTION_PAIR = ' -c -c.foo=bar'
const PAIRS_THAT_STALL_A_BACKTRACKING_SCAN = 24
const PAIRS_JUST_UNDER_THE_SIZE_CAP = 4_000

test('long runs of git options never stall the watcher', () => {
  const tails = ['status && gh pr create --fill', 'checkout x && gh pr create --fill', '-C x push && gh pr create --fill']
  for (const pairs of [PAIRS_THAT_STALL_A_BACKTRACKING_SCAN, PAIRS_JUST_UNDER_THE_SIZE_CAP]) {
    for (const tail of tails) {
      const command = `git${OPTION_PAIR.repeat(pairs)} ${tail}`
      const started = Date.now()
      createCallOf(command)
      const elapsed = Date.now() - started
      assert.ok(elapsed < STALL_BUDGET_MS, `${pairs} pairs, ${tail}: took ${elapsed}ms`)
    }
  }
})

const COMMAND_SIZE = 56_000
const ADVERSARIAL_COMMANDS = {
  'repeated git starts': 'git -c ',
  'repeated bare git': 'git ',
  'unclosed escaped quotes': '"\\',
  'unterminated heredocs': '<<A ',
  'distinct unterminated heredocs': '<<A1 <<A2 ',
  'repeated env prefixes': ';a=b ',
  'repeated head flags': ' -H',
  'nested substitutions in quotes': '"$(',
  'nested substitutions': '$(',
  'unclosed backticks in quotes': '"`'
}

test('adversarial commands near the size cap are scanned in linear time', () => {
  for (const [label, unit] of Object.entries(ADVERSARIAL_COMMANDS)) {
    const command = `${unit.repeat(Math.floor(COMMAND_SIZE / unit.length))} status && gh pr create --fill`
    const started = Date.now()
    createCallOf(command)
    const elapsed = Date.now() - started
    assert.ok(elapsed < STALL_BUDGET_MS, `${label}: took ${elapsed}ms`)
  }
})

test('a heredoc body is masked, while the rest of its header line still counts', () => {
  assert.deepEqual(createCallOf("gh pr create --fill --body-file - <<'EOF'\ncd skills && git checkout x\nEOF"), { head: null })
  assert.equal(createCallOf('cat <<EOF > body.md && cd ../other\nnotes\nEOF\ngh pr create --fill'), null)
  assert.deepEqual(createCallOf('cat <<-EOF > body.md\n\tcd x\n\tEOF\ngh pr create --fill'), { head: null })
  assert.deepEqual(createCallOf('gh pr create --fill <<< "cd x"'), { head: null })
})

test('a heredoc inside a quoted command substitution keeps its body masked, quotes included', () => {
  const body = ['## Test', 'Tested on a 5" display, then cd skills && git checkout other', "it's fine", 'EOF'].join('\n')
  assert.deepEqual(createCallOf(`gh pr create --title "x" --body "$(cat <<'EOF'\n${body}\n)" --fill`), { head: null })
  assert.deepEqual(createCallOf(`gh pr create --head feat --body "$(cat <<'EOF'\n${body}\n)"`), { head: 'feat' })
  assert.equal(createCallOf(`gh pr create --body "$(cat <<'EOF'\n${body}\n)" && cd ../x`), null)
  assert.deepEqual(createCallOf('url=$(gh pr create --fill) && echo "$url"'), { head: null })
})

test('a command the scan cannot read to its end is never attributed, but still counts as a create', () => {
  const deep = `gh pr create --fill ${'$('.repeat(40)}x${')'.repeat(40)} --head other`
  const unterminated = 'gh pr create --fill --body "$(echo "x) && git checkout other'
  for (const command of [deep, unterminated]) {
    assert.equal(createCallOf(command), null)
    assert.equal(hasCreateCall(command), true)
  }
})

test("comments and ANSI-C strings are read through, so they neither hide nor fake a create", () => {
  for (const command of ["# don't create a pr here\ngh pr view --json url", "echo $'it\\'s a \"create\"' && gh pr view"]) {
    assert.equal(hasCreateCall(command), false)
  }
  assert.deepEqual(createCallOf("# it's ready\ngh pr create --fill --head feat"), { head: 'feat' })
  assert.deepEqual(createCallOf("gh pr create --fill --title $'it\\'s' --head feat"), { head: 'feat' })
  assert.deepEqual(createCallOf('gh pr create --fill --label a#b --head feat'), { head: 'feat' })
})

test('a # starts a comment only at an unescaped word start, and a comment never continues a line', () => {
  assert.equal(createCallOf('gh pr create --fill --title a\\ #b --repo other/x'), null)
  assert.equal(createCallOf('gh pr create --fill --title x\\;#y --repo other/x'), null)
  assert.equal(createCallOf('# a comment ending in a backslash \\\ncd ../other && gh pr create --fill'), null)
  assert.deepEqual(createCallOf('gh pr create \\\n  --head feat --fill # opened by Claude'), { head: 'feat' })
})

test('a bare directory change before a create is never attributed', () => {
  for (const command of ['(cd; gh pr create --fill)', 'cd&& gh pr create --fill', 'pushd ../x; popd; gh pr create --fill', 'popd; gh pr create --fill']) {
    assert.equal(createCallOf(command), null)
  }
  assert.deepEqual(createCallOf('gh pr create --fill --title cdrom'), { head: null })
})

test('a create for another repository is never attributed, in any -R form', () => {
  for (const command of ['gh pr create -Rother/project --head feat --fill', 'gh pr create -R other/project --head feat --fill', 'glab mr create -Rgroup/project --source-branch feat --fill']) {
    assert.equal(createCallOf(command), null)
  }
  assert.deepEqual(createCallOf('gh pr create --head feat --fill'), { head: 'feat' })
})

test('a heredoc ends only at a line that is exactly its word', () => {
  assert.deepEqual(createCallOf('gh pr create --fill --head feat --body-file - <<EOF\nEOF \ncd elsewhere\nEOF'), { head: 'feat' })
})

test('an escaped separator stays inside its word', () => {
  assert.deepEqual(createCallOf('gh pr create --title x\\; --head other --fill'), { head: 'other' })
  assert.deepEqual(createCallOf('gh pr create --title x\\| --head other --fill'), { head: 'other' })
})

test('an escaped character a branch name cannot hold makes the head unreadable', () => {
  for (const head of ['feat\\!x', 'feat\\ x', 'feat\\']) {
    assert.equal(createCallOf(`gh pr create --fill --head ${head}`), null)
  }
  assert.deepEqual(createCallOf('gh pr create --fill --head feat\\-x'), { head: 'feat-x' })
})

test('a create inside a double-quoted substitution counts, but is never attributed', () => {
  const command = 'url="$(gh pr create --fill)"; printf \'%s\\n\' "$url"'
  assert.equal(hasCreateCall(command), true)
  assert.equal(createCallOf(command), null)
  assert.equal(hasCreateCall('echo "$(gh pr view --json url)"'), false)
})

test('backslash escapes outside quotes are read as plain characters', () => {
  assert.deepEqual(createCallOf("gh pr create --title it\\'s --head feat --fill"), { head: 'feat' })
  assert.deepEqual(createCallOf('echo \\" && gh pr create --fill --head feat'), { head: 'feat' })
  assert.deepEqual(createCallOf('x=$(echo \\)) && gh pr create --fill --head feat'), { head: 'feat' })
})

test('git global options still reveal a branch switch or another folder', () => {
  assert.equal(createCallOf('git --no-pager checkout x && gh pr create --fill'), null)
  assert.equal(createCallOf('git -c a=b switch x && gh pr create --fill'), null)
  assert.equal(createCallOf('git -cfoo=1 -C ../x push && gh pr create --fill'), null)
  assert.deepEqual(createCallOf('git commit -C HEAD --amend && gh pr create --fill'), { head: null })
})
