import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { reviewPrompt } from './review/lib.mjs'
import { cursorSkillName, groupByPrefix, groupSkills, prefixOf, removeSkillGroups } from './skill-groups.mjs'

const OPENSEO = 'https://github.com/every-app/open-seo/tree/main/plugins/openseo/skills --skill seo-coach'
const MICROLINK = 'https://github.com/microlinkhq/skills --skill loop-review --skill difftool'
const BLOG = '/Users/me/Projects/microlink/marketing/blog-style --skill write-blog-post'
const TYPESAFE = 'https://github.com/typesafe-ai/skills --skill typesafe-ai'

const setup = (t, names) => {
  const root = mkdtempSync(join(tmpdir(), 'skill-groups-'))
  t.after(() => rmSync(root, { recursive: true }))
  const dirs = {
    claudeDir: join(root, 'claude', 'skills'),
    groupsDir: join(root, 'claude', 'skill-groups'),
    cursorDir: join(root, 'cursor', 'skills'),
    agentsDir: join(root, 'agents')
  }
  mkdirSync(dirs.claudeDir, { recursive: true })
  for (const name of names) {
    mkdirSync(join(dirs.agentsDir, name), { recursive: true })
    writeFileSync(join(dirs.agentsDir, name, 'SKILL.md'), name)
    symlinkSync(relative(dirs.claudeDir, join(dirs.agentsDir, name)), join(dirs.claudeDir, name))
  }
  return dirs
}

const manifestOf = (dirs, prefix) =>
  JSON.parse(readFileSync(join(dirs.claudeDir, prefix, '.claude-plugin', 'plugin.json'), 'utf8'))

test('the prefix is the brand of the origin, or its owner', () => {
  const prefixes = {
    'https://github.com/every-app/open-seo/tree/main/plugins/openseo/skills': 'openseo',
    'https://github.com/microlinkhq/skills': 'microlink',
    'https://github.com/datadog-labs/agent-skills': 'datadog',
    'https://github.com/vercel-labs/agent-browser': 'vercel',
    'https://github.com/remotion-dev/skills': 'remotion',
    'https://specification.website': 'specification',
    'https://github.com/Leonxlnx/taste-skill': 'leonxlnx',
    'https://skills.example.com': 'skills-example-com'
  }
  for (const [source, prefix] of Object.entries(prefixes)) assert.equal(prefixOf(source), prefix)
})

test('sources sharing a prefix land in one group', () => {
  assert.deepEqual([...groupByPrefix([BLOG, MICROLINK])], [
    ['microlink', ['write-blog-post', 'loop-review', 'difftool']]
  ])
})

test('each skill moves from its bare link into its group, and running again changes nothing', async t => {
  const dirs = setup(t, ['seo-coach', 'loop-review', 'difftool'])
  for (let run = 0; run < 2; run++) {
    assert.deepEqual(await groupSkills([OPENSEO, MICROLINK], dirs), { grouped: 3, missing: [], conflicts: [] })
    assert.deepEqual(readdirSync(dirs.claudeDir).sort(), ['microlink', 'openseo'])
    assert.equal(manifestOf(dirs, 'openseo').name, 'openseo')
    assert.equal(
      realpathSync(join(dirs.claudeDir, 'microlink', 'skills', 'loop-review')),
      realpathSync(join(dirs.agentsDir, 'loop-review'))
    )
  }
})

test('a prefix named like its own skill replaces the bare link, not the skill', async t => {
  const dirs = setup(t, ['typesafe-ai'])
  await groupSkills([TYPESAFE], dirs)
  assert.equal(readFileSync(join(dirs.claudeDir, 'typesafe-ai', 'skills', 'typesafe-ai', 'SKILL.md'), 'utf8'), 'typesafe-ai')
  assert.deepEqual(readdirSync(join(dirs.agentsDir, 'typesafe-ai')), ['SKILL.md'])
})

test('only installed skills are linked, and a group without any is not created', async t => {
  const dirs = setup(t, ['loop-review'])
  assert.deepEqual(await groupSkills([OPENSEO, MICROLINK], dirs), {
    grouped: 1,
    missing: ['seo-coach', 'difftool'],
    conflicts: []
  })
  assert.deepEqual(readdirSync(dirs.claudeDir), ['microlink'])
  assert.deepEqual(readdirSync(join(dirs.claudeDir, 'microlink', 'skills')), ['loop-review'])
})

test('a skill dropped from the list leaves its group', async t => {
  const dirs = setup(t, ['loop-review', 'difftool'])
  await groupSkills([MICROLINK], dirs)
  await groupSkills([MICROLINK.replace(' --skill difftool', '')], dirs)
  assert.deepEqual(readdirSync(join(dirs.claudeDir, 'microlink', 'skills')), ['loop-review'])
})

test('nothing installed is reported, not thrown', async t => {
  const dirs = setup(t, [])
  assert.deepEqual(await groupSkills([OPENSEO], dirs), { grouped: 0, missing: ['seo-coach'], conflicts: [] })
})

test('an interrupted run converges on the next one', async t => {
  const leftovers = {
    'no manifest': () => {},
    'a truncated manifest': group => {
      mkdirSync(join(group, '.claude-plugin'))
      writeFileSync(join(group, '.claude-plugin', 'plugin.json'), '')
    },
    'a linked group and a bare link': (group, dirs) => symlinkSync(group, join(dirs.claudeDir, 'openseo'))
  }
  for (const [name, leave] of Object.entries(leftovers)) {
    await t.test(name, async t => {
      const dirs = setup(t, ['seo-coach'])
      const group = join(dirs.groupsDir, 'openseo')
      mkdirSync(group, { recursive: true })
      leave(group, dirs)
      assert.equal((await groupSkills([OPENSEO], dirs)).grouped, 1)
      assert.deepEqual(readdirSync(dirs.claudeDir), ['openseo'])
      assert.equal(manifestOf(dirs, 'openseo').name, 'openseo')
    })
  }
})

test('a taken prefix is reported, its skills stay bare, and other groups are created', async t => {
  const takenBy = {
    'a directory': dest => {
      mkdirSync(dest)
      writeFileSync(join(dest, 'notes.md'), 'mine')
    },
    'a dangling link': dest => symlinkSync('/nowhere', dest)
  }
  for (const [name, take] of Object.entries(takenBy)) {
    await t.test(name, async t => {
      const dirs = setup(t, ['seo-coach', 'loop-review'])
      const dest = join(dirs.claudeDir, 'openseo')
      take(dest)
      const { conflicts, grouped } = await groupSkills([OPENSEO, MICROLINK], dirs)
      assert.deepEqual({ conflicts, grouped }, { conflicts: [dest], grouped: 1 })
      assert.deepEqual(readdirSync(dirs.claudeDir).sort(), ['microlink', 'openseo', 'seo-coach'])
      assert.equal(existsSync(join(dest, '.claude-plugin')), false)
    })
  }
})

test('a directory or link of the user named like a skill is kept', async t => {
  const dirs = setup(t, ['loop-review'])
  const mine = join(dirs.claudeDir, 'seo-coach')
  const link = join(dirs.claudeDir, 'difftool')
  mkdirSync(join(dirs.agentsDir, 'seo-coach'))
  mkdirSync(join(dirs.agentsDir, 'difftool'))
  mkdirSync(mine)
  writeFileSync(join(mine, 'SKILL.md'), 'mine')
  symlinkSync('/elsewhere', link)
  await groupSkills([OPENSEO, MICROLINK], dirs)
  assert.equal(readFileSync(join(mine, 'SKILL.md'), 'utf8'), 'mine')
  assert.equal(readlinkSync(link), '/elsewhere')
})

test('files the user adds to a group survive grouping and removing', async t => {
  const dirs = setup(t, ['seo-coach'])
  await groupSkills([OPENSEO], dirs)
  const skills = join(dirs.groupsDir, 'openseo', 'skills')
  mkdirSync(join(skills, 'mine'))
  symlinkSync('/elsewhere', join(skills, 'linked'))
  await groupSkills([OPENSEO], dirs)
  await removeSkillGroups(dirs)
  assert.deepEqual(readdirSync(skills).sort(), ['linked', 'mine', 'seo-coach'])
})

test('a skill whose place in the group is taken is reported and stays bare', async t => {
  const dirs = setup(t, ['loop-review', 'difftool'])
  const taken = join(dirs.groupsDir, 'microlink', 'skills', 'difftool')
  mkdirSync(taken, { recursive: true })
  writeFileSync(join(taken, 'notes.md'), 'mine')
  assert.deepEqual(await groupSkills([MICROLINK], dirs), { grouped: 1, missing: [], conflicts: [taken] })
  assert.deepEqual(readdirSync(dirs.claudeDir).sort(), ['difftool', 'microlink'])
  assert.deepEqual(readdirSync(dirs.cursorDir), ['microlink-loop-review'])
  assert.equal(readFileSync(join(taken, 'notes.md'), 'utf8'), 'mine')
})

test('an unreadable skills directory is an error, not an empty one', async t => {
  const dirs = setup(t, [])
  writeFileSync(dirs.agentsDir, '')
  await assert.rejects(groupSkills([OPENSEO], dirs), { code: 'ENOTDIR' })
})

test('Cursor gets each skill once, as prefix-skill, and running again changes nothing', async t => {
  const dirs = setup(t, ['seo-coach', 'loop-review', 'difftool'])
  for (let run = 0; run < 2; run++) {
    await groupSkills([OPENSEO, MICROLINK], dirs)
    assert.deepEqual(readdirSync(dirs.cursorDir).sort(), [
      'microlink-difftool',
      'microlink-loop-review',
      'openseo-seo-coach'
    ])
    assert.equal(
      realpathSync(join(dirs.cursorDir, 'openseo-seo-coach')),
      realpathSync(join(dirs.agentsDir, 'seo-coach'))
    )
  }
  await groupSkills([MICROLINK], dirs)
  assert.deepEqual(readdirSync(dirs.cursorDir).sort(), ['microlink-difftool', 'microlink-loop-review'])
  await removeSkillGroups(dirs)
  assert.deepEqual(readdirSync(dirs.cursorDir), [])
})

test('a skill or link of the user in the Cursor directory is kept, and a taken name is reported', async t => {
  const dirs = setup(t, ['seo-coach', 'loop-review'])
  const taken = join(dirs.cursorDir, 'openseo-seo-coach')
  const alias = join(dirs.cursorDir, 'coach')
  mkdirSync(taken, { recursive: true })
  writeFileSync(join(taken, 'SKILL.md'), 'mine')
  symlinkSync(join(dirs.groupsDir, 'openseo', 'skills', 'seo-coach'), alias)
  symlinkSync(join(dirs.agentsDir, 'seo-coach'), join(dirs.cursorDir, 'my-seo-coach'))
  assert.deepEqual(await groupSkills([OPENSEO, MICROLINK], dirs), { grouped: 2, missing: ['difftool'], conflicts: [taken] })
  await removeSkillGroups(dirs)
  assert.deepEqual(readdirSync(dirs.cursorDir).sort(), ['coach', 'my-seo-coach', 'openseo-seo-coach'])
  assert.equal(readFileSync(join(taken, 'SKILL.md'), 'utf8'), 'mine')
})

test('links of the user that only resemble a generated Cursor link are kept', async t => {
  const dirs = setup(t, [])
  mkdirSync(dirs.cursorDir, { recursive: true })
  symlinkSync(join(dirs.groupsDir, '..', 'foo'), join(dirs.cursorDir, 'outside'))
  symlinkSync(join(dirs.groupsDir, 'openseo', 'other', 'seo-coach'), join(dirs.cursorDir, 'openseo-seo-coach'))
  await removeSkillGroups(dirs)
  assert.deepEqual(readdirSync(dirs.cursorDir).sort(), ['openseo-seo-coach', 'outside'])
})

test('the default directories are the ones Claude Code, Cursor and the skills CLI use', t => {
  const home = mkdtempSync(join(tmpdir(), 'skill-home-'))
  t.after(() => rmSync(home, { recursive: true }))
  mkdirSync(join(home, '.agents', 'skills', 'seo-coach'), { recursive: true })
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true })
  const script = `
    import { groupSkills } from ${JSON.stringify(join(import.meta.dirname, 'skill-groups.mjs'))}
    await groupSkills([${JSON.stringify(OPENSEO)}])`
  const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, HOME: home },
    encoding: 'utf8'
  })
  assert.equal(status, 0, stderr)
  const skill = realpathSync(join(home, '.agents', 'skills', 'seo-coach'))
  assert.equal(realpathSync(join(home, '.claude', 'skills', 'openseo', 'skills', 'seo-coach')), skill)
  assert.equal(realpathSync(join(home, '.cursor', 'skills', 'openseo-seo-coach')), skill)
  assert.deepEqual(readdirSync(join(home, '.claude')).sort(), ['skill-groups', 'skills'])
})

test('a broken Cursor directory fails before any Claude group is removed', async t => {
  const dirs = setup(t, ['seo-coach'])
  await groupSkills([OPENSEO], dirs)
  rmSync(dirs.cursorDir, { recursive: true })
  symlinkSync('/nowhere/skills', dirs.cursorDir)
  await assert.rejects(removeSkillGroups(dirs))
  assert.deepEqual(readdirSync(dirs.claudeDir), ['openseo'])
})

const hasFish = spawnSync('fish', ['--version']).status === 0

test('fish review sends the name Cursor knows in the current directory', { skip: !hasFish }, t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fish-review-')))
  t.after(() => rmSync(home, { recursive: true }))
  const repo = join(home, 'repo')
  const homeLink = join(home, 'home-link')
  const repoLink = join(home, 'repo-link')
  mkdirSync(repo)
  symlinkSync(home, homeLink)
  symlinkSync(repo, repoLink)
  const functions = join(import.meta.dirname, '..', '.config', 'fish', 'conf.d', 'functions.fish')
  const run = (cwd, HOME = home) => spawnSync('fish', ['--no-config', '-c', `
    cd '${cwd}'
    source '${functions}'
    function cursor-agent; echo $argv; end
    review URL`], { env: { PATH: process.env.PATH, HOME }, encoding: 'utf8' }).stdout.trim()
  for (const cwd of [repo, repoLink]) assert.equal(run(cwd), `--yolo ${reviewPrompt('URL')}`)
  for (const cwd of [home, homeLink]) assert.equal(run(cwd), '--yolo /loop-review URL')
  assert.equal(run(home, homeLink), '--yolo /loop-review URL')
})

test('/review sends Cursor the name loop-review is linked under', () => {
  const command = cursorSkillName(prefixOf(MICROLINK.split(' ')[0]), 'loop-review')
  assert.equal(reviewPrompt('URL'), `/${command} URL`)
})

test('removing groups keeps the skills, other links and plugins made by hand', async t => {
  const dirs = setup(t, ['loop-review', 'review'])
  const manual = join(dirs.claudeDir, 'manual', '.claude-plugin')
  mkdirSync(manual, { recursive: true })
  writeFileSync(join(manual, 'plugin.json'), 'null')
  await groupSkills([MICROLINK], dirs)
  await removeSkillGroups(dirs)
  assert.deepEqual(readdirSync(dirs.claudeDir).sort(), ['manual', 'review'])
  assert.ok(existsSync(join(dirs.agentsDir, 'loop-review', 'SKILL.md')))
})
