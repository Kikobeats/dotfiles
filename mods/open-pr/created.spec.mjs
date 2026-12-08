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

const { createCallOf } = await import('./hooks/created.ts')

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

test('git global options still reveal a branch switch or another folder', () => {
  assert.equal(createCallOf('git --no-pager checkout x && gh pr create --fill'), null)
  assert.equal(createCallOf('git -c a=b switch x && gh pr create --fill'), null)
  assert.equal(createCallOf('git -cfoo=1 -C ../x push && gh pr create --fill'), null)
  assert.deepEqual(createCallOf('git commit -C HEAD --amend && gh pr create --fill'), { head: null })
})
