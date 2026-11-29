import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { reviewPrompt } from './review/lib.mjs'
import { groupByPrefix, groupSkills, prefixOf, prefixedName, removeSkillGroups } from './skill-groups.mjs'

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

const linkOldPlugin = (dirs, prefix) => {
  const group = join(dirs.groupsDir, prefix)
  mkdirSync(join(group, '.claude-plugin'), { recursive: true })
  writeFileSync(join(group, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: prefix }))
  symlinkSync(group, join(dirs.claudeDir, prefix))
}

test('the prefix is the brand of the origin, or its owner', () => {
  const prefixes = {
    'https://github.com/every-app/open-seo/tree/main/plugins/openseo/skills': 'openseo',
    'https://github.com/microlinkhq/skills': 'microlink',
    'https://github.com/jakubkrehel/skills/tree/031c5bf20429b1ae73e0994bed107bdb259a13fb/skills/teardown': 'jakubkrehel',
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

test('Claude Code gets each skill once, as prefix-skill, and running again changes nothing', async t => {
  const dirs = setup(t, ['seo-coach', 'loop-review', 'difftool'])
  for (let run = 0; run < 2; run++) {
    assert.deepEqual(await groupSkills([OPENSEO, MICROLINK], dirs), { grouped: 3, missing: [], conflicts: [] })
    assert.deepEqual(readdirSync(dirs.claudeDir).sort(), [
      'microlink-difftool',
      'microlink-loop-review',
      'openseo-seo-coach'
    ])
    assert.equal(
      realpathSync(join(dirs.claudeDir, 'microlink-loop-review')),
      realpathSync(join(dirs.agentsDir, 'loop-review'))
    )
  }
  await removeSkillGroups(dirs)
  assert.deepEqual(readdirSync(dirs.claudeDir), [])
})

test('a prefixed name equal to the bare name of another skill links both, in any order', async t => {
  const specs = ['https://github.com/every-app/open-seo --skill seo', 'https://github.com/zed/skills --skill openseo-seo']
  for (const order of [specs, specs.toReversed()]) {
    const dirs = setup(t, ['seo', 'openseo-seo'])
    assert.deepEqual(await groupSkills(order, dirs), { grouped: 2, missing: [], conflicts: [] })
    for (const dir of [dirs.claudeDir, dirs.cursorDir]) {
      assert.deepEqual(readdirSync(dir).sort(), ['openseo-seo', 'zed-openseo-seo'])
      assert.equal(readFileSync(join(dir, 'openseo-seo', 'SKILL.md'), 'utf8'), 'seo')
    }
  }
})

test('a bare link stays when its own prefixed link cannot be made, in any order', async t => {
  const specs = ['https://github.com/every-app/open-seo --skill seo', 'https://github.com/zed/skills --skill openseo-seo']
  const blockedBy = {
    'its place in the group': dirs => join(dirs.groupsDir, 'zed', 'skills', 'openseo-seo'),
    'its Claude Code name': dirs => join(dirs.claudeDir, 'zed-openseo-seo')
  }
  for (const [name, blockedPath] of Object.entries(blockedBy)) {
    for (const order of [specs, specs.toReversed()]) {
      await t.test(`${name}, ${order === specs ? 'in' : 'against'} list order`, async t => {
        const dirs = setup(t, ['seo', 'openseo-seo'])
        const blocked = blockedPath(dirs)
        mkdirSync(blocked, { recursive: true })
        writeFileSync(join(blocked, 'notes.md'), 'mine')
        const { grouped, conflicts } = await groupSkills(order, dirs)
        const bare = join(dirs.claudeDir, 'openseo-seo')
        assert.equal(grouped, 0)
        assert.deepEqual(conflicts.sort(), [blocked, bare].sort())
        assert.equal(readFileSync(join(bare, 'SKILL.md'), 'utf8'), 'openseo-seo')
        assert.ok(existsSync(join(dirs.claudeDir, 'seo', 'SKILL.md')))
        assert.equal(readFileSync(join(dirs.cursorDir, 'openseo-seo', 'SKILL.md'), 'utf8'), 'seo')
      })
    }
  }
})

test('two skills with the same prefixed name give it to the same one in both apps, in any order', async t => {
  const specs = ['https://github.com/a-b/skills --skill c', 'https://github.com/a/skills --skill b-c']
  for (const order of [specs, specs.toReversed()]) {
    const dirs = setup(t, ['c', 'b-c'])
    const { grouped, conflicts } = await groupSkills(order, dirs)
    assert.equal(grouped, 1)
    assert.deepEqual(conflicts, [join(dirs.claudeDir, 'a-b-c'), join(dirs.cursorDir, 'a-b-c')])
    for (const dir of [dirs.claudeDir, dirs.cursorDir]) {
      assert.equal(readFileSync(join(dir, 'a-b-c', 'SKILL.md'), 'utf8'), 'b-c')
    }
  }
})

test('Claude Code and Cursor get the same names', async t => {
  const dirs = setup(t, ['seo-coach', 'loop-review', 'difftool', 'typesafe-ai'])
  await groupSkills([OPENSEO, MICROLINK, TYPESAFE], dirs)
  assert.deepEqual(readdirSync(dirs.claudeDir).sort(), readdirSync(dirs.cursorDir).sort())
})

test('the old plugin links are replaced, so no skill keeps its prefix:skill name', async t => {
  const dirs = setup(t, ['seo-coach', 'typesafe-ai'])
  rmSync(join(dirs.claudeDir, 'typesafe-ai'))
  for (const prefix of ['openseo', 'typesafe-ai', 'dropped']) linkOldPlugin(dirs, prefix)
  await groupSkills([OPENSEO, TYPESAFE], dirs)
  assert.deepEqual(readdirSync(dirs.claudeDir).sort(), ['openseo-seo-coach', 'typesafe-ai-typesafe-ai'])
})

test('a prefix named like its own skill replaces the bare link, not the skill', async t => {
  const dirs = setup(t, ['typesafe-ai'])
  await groupSkills([TYPESAFE], dirs)
  assert.deepEqual(readdirSync(dirs.claudeDir), ['typesafe-ai-typesafe-ai'])
  assert.equal(readFileSync(join(dirs.claudeDir, 'typesafe-ai-typesafe-ai', 'SKILL.md'), 'utf8'), 'typesafe-ai')
  assert.deepEqual(readdirSync(join(dirs.agentsDir, 'typesafe-ai')), ['SKILL.md'])
})

test('only installed skills are linked, and a group without any is not created', async t => {
  const dirs = setup(t, ['loop-review'])
  assert.deepEqual(await groupSkills([OPENSEO, MICROLINK], dirs), {
    grouped: 1,
    missing: ['seo-coach', 'difftool'],
    conflicts: []
  })
  assert.deepEqual(readdirSync(dirs.claudeDir), ['microlink-loop-review'])
  assert.deepEqual(readdirSync(dirs.groupsDir), ['microlink'])
})

test('a skill dropped from the list leaves its group', async t => {
  const dirs = setup(t, ['loop-review', 'difftool'])
  await groupSkills([MICROLINK], dirs)
  await groupSkills([MICROLINK.replace(' --skill difftool', '')], dirs)
  assert.deepEqual(readdirSync(dirs.claudeDir), ['microlink-loop-review'])
  assert.deepEqual(readdirSync(join(dirs.groupsDir, 'microlink', 'skills')), ['loop-review'])
})

test('nothing installed is reported, not thrown', async t => {
  const dirs = setup(t, [])
  assert.deepEqual(await groupSkills([OPENSEO], dirs), { grouped: 0, missing: ['seo-coach'], conflicts: [] })
})

test('an interrupted run converges on the next one', async t => {
  const leftovers = {
    'an empty group': () => {},
    'an old plugin link and a bare link': (group, dirs) => symlinkSync(group, join(dirs.claudeDir, 'openseo')),
    'a prefixed link and a bare link': (group, dirs) =>
      symlinkSync(join(group, 'skills', 'seo-coach'), join(dirs.claudeDir, 'openseo-seo-coach'))
  }
  for (const [name, leave] of Object.entries(leftovers)) {
    await t.test(name, async t => {
      const dirs = setup(t, ['seo-coach'])
      const group = join(dirs.groupsDir, 'openseo')
      mkdirSync(group, { recursive: true })
      leave(group, dirs)
      assert.equal((await groupSkills([OPENSEO], dirs)).grouped, 1)
      assert.deepEqual(readdirSync(dirs.claudeDir), ['openseo-seo-coach'])
    })
  }
})

test('a taken Claude Code name is reported, its skill stays bare there, and the rest are linked', async t => {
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
      const dest = join(dirs.claudeDir, 'openseo-seo-coach')
      take(dest)
      const { conflicts, grouped } = await groupSkills([OPENSEO, MICROLINK], dirs)
      assert.deepEqual({ conflicts, grouped }, { conflicts: [dest], grouped: 1 })
      assert.deepEqual(readdirSync(dirs.claudeDir).sort(), [
        'microlink-loop-review',
        'openseo-seo-coach',
        'seo-coach'
      ])
      assert.deepEqual(readdirSync(dirs.cursorDir).sort(), ['microlink-loop-review', 'openseo-seo-coach'])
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
  assert.deepEqual(readdirSync(dirs.claudeDir).sort(), ['difftool', 'microlink-loop-review'])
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

test('links of the user that only resemble a generated link are kept', async t => {
  const dirs = setup(t, [])
  for (const dir of [dirs.claudeDir, dirs.cursorDir]) {
    mkdirSync(dir, { recursive: true })
    symlinkSync(join(dirs.groupsDir, '..', 'foo'), join(dir, 'outside'))
    symlinkSync(join(dirs.groupsDir, 'openseo', 'skills', 'seo-coach'), join(dir, 'coach'))
    symlinkSync(join(dirs.groupsDir, 'openseo'), join(dir, 'my-openseo'))
    symlinkSync(join(dirs.groupsDir, 'openseo', 'other', 'seo-coach'), join(dir, 'openseo-seo-coach'))
  }
  await removeSkillGroups(dirs)
  for (const dir of [dirs.claudeDir, dirs.cursorDir]) {
    assert.deepEqual(readdirSync(dir).sort(), ['coach', 'my-openseo', 'openseo-seo-coach', 'outside'])
  }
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
  assert.equal(realpathSync(join(home, '.claude', 'skills', 'openseo-seo-coach')), skill)
  assert.equal(realpathSync(join(home, '.cursor', 'skills', 'openseo-seo-coach')), skill)
  assert.deepEqual(readdirSync(join(home, '.claude')).sort(), ['skill-groups', 'skills'])
})

test('a broken Cursor directory fails before any Claude Code link is removed', async t => {
  const dirs = setup(t, ['seo-coach'])
  await groupSkills([OPENSEO], dirs)
  rmSync(dirs.cursorDir, { recursive: true })
  symlinkSync('/nowhere/skills', dirs.cursorDir)
  await assert.rejects(removeSkillGroups(dirs))
  assert.deepEqual(readdirSync(dirs.claudeDir), ['openseo-seo-coach'])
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
  const command = prefixedName(prefixOf(MICROLINK.split(' ')[0]), 'loop-review')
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
