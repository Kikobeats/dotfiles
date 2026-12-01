import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { reviewPrompt } from './review/lib.mjs'
import { groupByPrefix, groupSkills, prefixOf, prefixedName, removeSkillGroups } from './skill-groups.mjs'

const OPENSEO = 'https://github.com/every-app/open-seo/tree/main/plugins/openseo/skills --skill seo-coach'
const MICROLINK = 'https://github.com/microlinkhq/skills --skill loop-review --skill difftool'
const BLOG = '/Users/me/Projects/microlink/marketing/blog-style --skill write-blog-post'
const TYPESAFE = 'https://github.com/typesafe-ai/skills --skill typesafe-ai'

const skillFile = (name, body = name) => `---\nname: ${name}\n---\n${body}`
const readBody = path => readFileSync(path, 'utf8').split('---\n').at(-1)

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
    writeFileSync(join(dirs.agentsDir, name, 'SKILL.md'), skillFile(name))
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
    assert.deepEqual(await groupSkills([OPENSEO, MICROLINK], dirs), { grouped: 3, missing: [], conflicts: [], unnamed: [] })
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
    assert.deepEqual(await groupSkills(order, dirs), { grouped: 2, missing: [], conflicts: [], unnamed: [] })
    for (const dir of [dirs.claudeDir, dirs.cursorDir]) {
      assert.deepEqual(readdirSync(dir).sort(), ['openseo-seo', 'zed-openseo-seo'])
      assert.equal(readBody(join(dir, 'openseo-seo', 'SKILL.md')), 'seo')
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
        assert.equal(readBody(join(bare, 'SKILL.md')), 'openseo-seo')
        assert.ok(existsSync(join(dirs.claudeDir, 'seo', 'SKILL.md')))
        assert.equal(readBody(join(dirs.cursorDir, 'openseo-seo', 'SKILL.md')), 'seo')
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
      assert.equal(readBody(join(dir, 'a-b-c', 'SKILL.md')), 'b-c')
    }
  }
})

test('Claude Code and Cursor get the same names', async t => {
  const dirs = setup(t, ['seo-coach', 'loop-review', 'difftool', 'typesafe-ai'])
  await groupSkills([OPENSEO, MICROLINK, TYPESAFE], dirs)
  assert.deepEqual(readdirSync(dirs.claudeDir).sort(), readdirSync(dirs.cursorDir).sort())
})

const writeSkill = (dirs, name, content) => writeFileSync(join(dirs.agentsDir, name, 'SKILL.md'), content)
const readSkill = (dirs, name) => readFileSync(join(dirs.agentsDir, name, 'SKILL.md'), 'utf8')

test('grok and Codex, which read the name in SKILL.md, get the prefixed one, and running again changes nothing', async t => {
  const contents = {
    'name first': name => `---\nname: ${name}\ndescription: Coach\n---\nname: body\n`,
    'a nested name': name => `---\nname: ${name}\ndescription: >-\n  Coach\nmetadata:\n  name: nested\n---\nbody\n`,
    'Windows line endings': name => `---\r\nname: ${name}\r\ndescription: Coach\r\n---\r\nbody\r\n`
  }
  for (const [title, content] of Object.entries(contents)) {
    await t.test(title, async t => {
      const dirs = setup(t, ['seo-coach'])
      writeSkill(dirs, 'seo-coach', content('seo-coach'))
      for (let run = 0; run < 2; run++) {
        await groupSkills([OPENSEO], dirs)
        assert.equal(readSkill(dirs, 'seo-coach'), content('openseo-seo-coach'))
      }
      assert.deepEqual(readdirSync(dirs.agentsDir), ['seo-coach'])
    })
  }
})

test('a second run does not write SKILL.md again', async t => {
  const dirs = setup(t, ['seo-coach'])
  const inode = () => statSync(join(dirs.agentsDir, 'seo-coach', 'SKILL.md')).ino
  await groupSkills([OPENSEO], dirs)
  const before = inode()
  await groupSkills([OPENSEO], dirs)
  assert.equal(inode(), before)
})

test('quotes, a byte order mark and a trailing comment do not hide the name', async t => {
  for (const content of [
    '---\nname: "seo-coach"\n---\n',
    "---\nname: 'seo-coach'\n---\n",
    '\uFEFF---\nname: seo-coach\n---\n',
    '---\nname: seo-coach # coach\n---\n'
  ]) {
    const dirs = setup(t, ['seo-coach'])
    writeSkill(dirs, 'seo-coach', content)
    const { unnamed } = await groupSkills([OPENSEO], dirs)
    assert.deepEqual(unnamed, [])
    assert.equal(readSkill(dirs, 'seo-coach').match(/name: ["']?([\w-]+)/)[1], 'openseo-seo-coach')
  }
})

test('a name that cannot be read safely is left alone and reported', async t => {
  const contents = [
    'name: seo-coach\n',
    '---\ndescription: Coach\n---\nname: seo-coach\n',
    '---\nname: >-\n  seo-coach\n---\n',
    '---\nname:\n  seo-coach\n---\n',
    '---\n"name": seo-coach\n---\n',
    '---\nname : seo-coach\n---\n',
    '---\n{name: seo-coach}\n---\n',
    '---\nname: another\n---\n',
    '---\nname: seo-coach\n  extra words\n---\n',
    '---\nname: seo-coach\n\n  extra\n---\n',
    '---\nname: seo-coach\n# comment\n  extra\n---\n',
    '---\nname: seo-coach\ndescription: Coach\n',
    '---\n\nSome prose.\nname: seo-coach\nmore prose\n',
    '---\nname: seo-coach\nname: another\n---\n',
    '---\nname: seo-coach\n"name": another\n---\n',
    '---\ndescription: "Coach\nname: seo-coach\n"\nname: another\n---\n',
    '---\nmetadata: {\nname: seo-coach\n}\n---\n',
    '---\nname:seo-coach\n---\n',
    '---\nname: seo-coach\ndescription: |\n  Coach\n  ---\n  more\n---\n',
    '---\ndescription: |\n  Coach\n  ---\nname: seo-coach\n---\n'
  ]
  for (const content of contents) {
    const dirs = setup(t, ['seo-coach'])
    writeSkill(dirs, 'seo-coach', content)
    const { grouped, unnamed } = await groupSkills([OPENSEO], dirs)
    assert.deepEqual({ grouped, unnamed }, { grouped: 1, unnamed: ['seo-coach'] }, content)
    assert.equal(readSkill(dirs, 'seo-coach'), content)
  }
})

test('only the name changes in a file that is not valid UTF-8, and its permissions stay', async t => {
  const umask = process.umask(0o077)
  t.after(() => process.umask(umask))
  for (const mode of [0o600, 0o755]) {
    const dirs = setup(t, ['seo-coach'])
    const path = join(dirs.agentsDir, 'seo-coach', 'SKILL.md')
    const bytes = name => Buffer.concat([Buffer.from(skillFile(name, 'café caf')), Buffer.from([0xe9, 0x0a])])
    rmSync(path)
    writeFileSync(path, bytes('seo-coach'))
    chmodSync(path, mode)
    await groupSkills([OPENSEO], dirs)
    assert.deepEqual(readFileSync(path), bytes('openseo-seo-coach'))
    assert.equal(statSync(path).mode & 0o777, mode)
  }
})

test('a failed replacement is reported, leaves no file behind, and works on the next run', async t => {
  const dirs = setup(t, ['seo-coach'])
  const rename = t.mock.method(fs, 'rename', async () => { throw new Error('rename failed') })
  assert.deepEqual((await groupSkills([OPENSEO], dirs)).unnamed, ['seo-coach'])
  assert.equal(rename.mock.callCount(), 1)
  assert.deepEqual(readdirSync(join(dirs.agentsDir, 'seo-coach')), ['SKILL.md'])
  assert.equal(readSkill(dirs, 'seo-coach'), skillFile('seo-coach'))
  rename.mock.restore()
  assert.deepEqual((await groupSkills([OPENSEO], dirs)).unnamed, [])
  assert.equal(readSkill(dirs, 'seo-coach'), skillFile('openseo-seo-coach', 'seo-coach'))
})

test('a file already at the temporary path is kept', async t => {
  const dirs = setup(t, ['seo-coach'])
  const taken = join(dirs.agentsDir, 'seo-coach', `SKILL.md.${process.pid}.tmp`)
  writeFileSync(taken, 'mine')
  assert.deepEqual((await groupSkills([OPENSEO], dirs)).unnamed, ['seo-coach'])
  assert.equal(readFileSync(taken, 'utf8'), 'mine')
})

test('a skill that cannot be read is reported, and the next one is still renamed', async t => {
  const breakWith = {
    'a file in place of its folder': skill => writeFileSync(skill, ''),
    'a link to itself': skill => symlinkSync(skill, skill)
  }
  for (const [title, replace] of Object.entries(breakWith)) {
    await t.test(title, async t => {
      const dirs = setup(t, ['seo-coach', 'loop-review'])
      const skill = join(dirs.agentsDir, 'seo-coach')
      rmSync(skill, { recursive: true })
      replace(skill)
      const { unnamed } = await groupSkills([OPENSEO, MICROLINK], dirs)
      assert.deepEqual(unnamed, ['seo-coach'])
      assert.equal(readSkill(dirs, 'loop-review'), skillFile('microlink-loop-review', 'loop-review'))
    })
  }
})

test('a file outside the installed skills is never changed', async t => {
  const links = {
    'a linked folder': (skill, source) => {
      rmSync(skill, { recursive: true })
      symlinkSync(source, skill)
    },
    'a linked SKILL.md': (skill, source) => {
      rmSync(join(skill, 'SKILL.md'))
      symlinkSync(join(source, 'SKILL.md'), join(skill, 'SKILL.md'))
    },
    'a hard-linked SKILL.md': (skill, source) => {
      rmSync(join(skill, 'SKILL.md'))
      linkSync(join(source, 'SKILL.md'), join(skill, 'SKILL.md'))
    }
  }
  for (const [title, link] of Object.entries(links)) {
    await t.test(title, async t => {
      const dirs = setup(t, ['seo-coach'])
      const source = join(dirs.agentsDir, '..', 'source')
      mkdirSync(source)
      writeFileSync(join(source, 'SKILL.md'), skillFile('seo-coach'))
      link(join(dirs.agentsDir, 'seo-coach'), source)
      const { unnamed } = await groupSkills([OPENSEO], dirs)
      assert.equal(readFileSync(join(source, 'SKILL.md'), 'utf8'), skillFile('seo-coach'))
      assert.deepEqual(unnamed, title === 'a hard-linked SKILL.md' ? [] : ['seo-coach'])
      assert.deepEqual(readdirSync(source), ['SKILL.md'])
    })
  }
})

test('a read-only SKILL.md is renamed, and a SKILL.md that is a directory is reported', async t => {
  const dirs = setup(t, ['seo-coach', 'loop-review'])
  const path = join(dirs.agentsDir, 'seo-coach', 'SKILL.md')
  rmSync(path)
  writeFileSync(path, skillFile('seo-coach'), { mode: 0o444 })
  rmSync(join(dirs.agentsDir, 'loop-review', 'SKILL.md'))
  mkdirSync(join(dirs.agentsDir, 'loop-review', 'SKILL.md'))
  const { grouped, unnamed } = await groupSkills([OPENSEO, MICROLINK], dirs)
  assert.deepEqual({ grouped, unnamed }, { grouped: 2, unnamed: ['loop-review'] })
  assert.equal(readSkill(dirs, 'seo-coach'), skillFile('openseo-seo-coach', 'seo-coach'))
  assert.ok(lstatSync(path).isFile())
})

test('a skill that cannot get its prefixed name keeps its own, or gets it back', async t => {
  const takenBy = {
    'its Claude Code name': dirs => join(dirs.claudeDir, 'openseo-seo-coach'),
    'its place in the group': dirs => join(dirs.groupsDir, 'openseo', 'skills', 'seo-coach')
  }
  for (const [title, takenPath] of Object.entries(takenBy)) {
    for (const groupedBefore of [false, true]) {
      await t.test(`${title}, ${groupedBefore ? 'after' : 'before'} the first run`, async t => {
        const dirs = setup(t, ['seo-coach'])
        if (groupedBefore) await groupSkills([OPENSEO], dirs)
        const taken = takenPath(dirs)
        rmSync(taken, { force: true })
        mkdirSync(taken, { recursive: true })
        const { grouped, conflicts } = await groupSkills([OPENSEO], dirs)
        assert.deepEqual({ grouped, conflicts }, { grouped: 0, conflicts: [taken] })
        assert.equal(readSkill(dirs, 'seo-coach'), skillFile('seo-coach'))
      })
    }
  }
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
  assert.equal(readBody(join(dirs.claudeDir, 'typesafe-ai-typesafe-ai', 'SKILL.md')), 'typesafe-ai')
  assert.deepEqual(readdirSync(join(dirs.agentsDir, 'typesafe-ai')), ['SKILL.md'])
})

test('only installed skills are linked, and a group without any is not created', async t => {
  const dirs = setup(t, ['loop-review'])
  assert.deepEqual(await groupSkills([OPENSEO, MICROLINK], dirs), {
    grouped: 1,
    missing: ['seo-coach', 'difftool'],
    conflicts: [],
    unnamed: []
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
  assert.deepEqual(await groupSkills([OPENSEO], dirs), { grouped: 0, missing: ['seo-coach'], conflicts: [], unnamed: [] })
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
  assert.deepEqual(await groupSkills([MICROLINK], dirs), { grouped: 1, missing: [], conflicts: [taken], unnamed: [] })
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
  assert.deepEqual(await groupSkills([OPENSEO, MICROLINK], dirs), { grouped: 2, missing: ['difftool'], conflicts: [taken], unnamed: [] })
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

test('fish review sends grok the same prompt as /review, from any directory', { skip: !hasFish }, t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'fish-review-')))
  t.after(() => rmSync(home, { recursive: true }))
  const repo = join(home, 'repo')
  mkdirSync(repo)
  const functions = join(import.meta.dirname, '..', '.config', 'fish', 'conf.d', 'functions.fish')
  for (const cwd of [repo, home]) {
    const { stdout } = spawnSync('fish', ['--no-config', '-c', `
      cd '${cwd}'
      source '${functions}'
      function grok; echo $argv; end
      review URL`], { env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' })
    assert.equal(stdout.trim(), `--yolo ${reviewPrompt('URL')}`)
  }
})

test('/review sends grok the name loop-review is linked under', () => {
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
