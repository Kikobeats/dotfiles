import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fakeBin } from './fake-bin.mjs'
import { installSkill } from './install-skill.mjs'
import { prefixOf } from './skill-groups.mjs'
import { SKILLS } from './sources.mjs'
import { tempDir } from './temp-dir.mjs'

const RECORD_CALL = "require('node:fs').writeFileSync(process.env.NPX_CALL, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }))"

const LOCAL_SKILLS = SKILLS.filter(spec => !spec.startsWith('https://'))

const setEnv = (t, values) => {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]))
  Object.assign(process.env, values)
  t.after(() => Object.assign(process.env, previous))
}

test('a local skill installs from a home directory with a space, under the microlink prefix', async t => {
  const root = tempDir('install-skill-')
  t.after(() => rmSync(root, { recursive: true }))
  const home = join(root, 'my home')
  mkdirSync(home)
  const call = join(root, 'call.json')
  setEnv(t, { HOME: home, NPX_CALL: call, PATH: `${fakeBin(t, 'npx', RECORD_CALL)}:${process.env.PATH}` })

  const installed = []
  for (const spec of LOCAL_SKILLS) {
    await installSkill(spec)
    const { cwd, args } = JSON.parse(readFileSync(call, 'utf8'))
    const source = args[args.indexOf('add') + 1]
    installed.push([
      resolve(cwd, source).slice(realpathSync(home).length),
      args[args.indexOf('--skill') + 1],
      prefixOf(spec.split(' ')[0])
    ])
  }

  assert.deepEqual(installed, [
    ['/Projects/microlink/marketing/blog-style', 'write-blog-post', 'microlink'],
    ['/Projects/microlink/marketing/tweet-style', 'write-tweet', 'microlink']
  ])
})
