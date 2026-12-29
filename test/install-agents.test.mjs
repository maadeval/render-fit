import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { registerSkills } from '../cli/lib/agents.mjs'

const SKILL_TARGETS = [
  ['.agents', 'skills', 'render-fit', 'SKILL.md'],
  ['.claude', 'skills', 'render-fit', 'SKILL.md'],
  ['.pi', 'agent', 'skills', 'render-fit', 'SKILL.md'],
  ['.config', 'opencode', 'skills', 'render-fit', 'SKILL.md'],
  ['.gemini', 'skills', 'render-fit', 'SKILL.md'],
]

const COMMAND_TARGETS = [
  [['.claude', 'commands', 'render-fit.md'], ['claude-render-fit.md']],
  [['.config', 'opencode', 'commands', 'render-fit.md'], ['opencode-render-fit.md']],
  [['.gemini', 'commands', 'render-fit.toml'], ['gemini-render-fit.toml']],
  [['.pi', 'agent', 'prompts', 'render-fit.md'], ['pi-render-fit.md']],
]

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'render-fit-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

async function makeFixtures(t, { skill = true, wrappers = null } = {}) {
  const root = await makeTempDir(t)
  const appDir = path.join(root, 'app')
  const home = path.join(root, 'home')
  await fs.mkdir(path.join(home), { recursive: true })
  await fs.mkdir(appDir, { recursive: true })
  if (skill) {
    await fs.mkdir(path.join(appDir, 'skill'), { recursive: true })
    await fs.writeFile(path.join(appDir, 'skill', 'SKILL.md'), '# render-fit skill fixture\n')
  }
  const allWrappers = wrappers ?? ['claude-render-fit.md', 'opencode-render-fit.md', 'gemini-render-fit.toml', 'pi-render-fit.md']
  if (allWrappers.length) {
    await fs.mkdir(path.join(appDir, 'wrappers', 'commands'), { recursive: true })
    for (const file of allWrappers) {
      await fs.writeFile(path.join(appDir, 'wrappers', 'commands', file), `fixture:${file}\n`)
    }
  }
  return { root, appDir, home }
}

test('registerSkills copies the skill and all command wrappers into the fake home and writes agents.json', async (t) => {
  const { appDir, home } = await makeFixtures(t)
  const result = await registerSkills({ appDir, home })

  const expectedSkillTargets = SKILL_TARGETS.map((parts) => path.join(home, ...parts))
  const expectedCommandTargets = COMMAND_TARGETS.map(([target]) => path.join(home, ...target))
  const expected = [...expectedSkillTargets, ...expectedCommandTargets]

  assert.deepEqual([...result], expected)
  assert.deepEqual(result.missing, [])

  for (const target of expectedSkillTargets) {
    assert.equal(await fs.readFile(target, 'utf8'), '# render-fit skill fixture\n')
  }
  for (const [target, [source]] of COMMAND_TARGETS) {
    const targetPath = path.join(home, ...target)
    assert.equal(await fs.readFile(targetPath, 'utf8'), `fixture:${source}\n`)
  }

  const registry = JSON.parse(await fs.readFile(path.join(appDir, 'agents.json'), 'utf8'))
  assert.deepEqual(registry, expected)
})

test('registerSkills is idempotent and repairs changed copies', async (t) => {
  const { appDir, home } = await makeFixtures(t)
  const first = await registerSkills({ appDir, home })
  const registryFirst = JSON.parse(await fs.readFile(path.join(appDir, 'agents.json'), 'utf8'))

  const skillTarget = path.join(home, '.claude', 'skills', 'render-fit', 'SKILL.md')
  await fs.writeFile(skillTarget, 'stale\n')

  const second = await registerSkills({ appDir, home })
  const registrySecond = JSON.parse(await fs.readFile(path.join(appDir, 'agents.json'), 'utf8'))

  assert.deepEqual([...second], [...first])
  assert.deepEqual(registrySecond, registryFirst)
  assert.equal(await fs.readFile(skillTarget, 'utf8'), '# render-fit skill fixture\n')
})

test('registerSkills reports missing wrapper sources without failing', async (t) => {
  const { appDir, home } = await makeFixtures(t, { wrappers: ['claude-render-fit.md', 'pi-render-fit.md'] })
  const result = await registerSkills({ appDir, home })

  const expected = [
    ...SKILL_TARGETS.map((parts) => path.join(home, ...parts)),
    ...COMMAND_TARGETS.slice(0, 1).map(([target]) => path.join(home, ...target)),
    ...COMMAND_TARGETS.slice(3, 4).map(([target]) => path.join(home, ...target)),
  ]
  assert.deepEqual([...result], expected)
  assert.deepEqual(
    result.missing.sort(),
    [
      path.join(appDir, 'wrappers', 'commands', 'gemini-render-fit.toml'),
      path.join(appDir, 'wrappers', 'commands', 'opencode-render-fit.md'),
    ].sort(),
  )

  const registry = JSON.parse(await fs.readFile(path.join(appDir, 'agents.json'), 'utf8'))
  assert.deepEqual(registry, expected)
  await assert.rejects(fs.access(path.join(home, '.gemini', 'commands', 'render-fit.toml')))
})

test('registerSkills reports a missing skill source without failing', async (t) => {
  const { appDir, home } = await makeFixtures(t, { skill: false })
  const result = await registerSkills({ appDir, home })
  assert.equal(result.length, 4)
  assert.deepEqual(result.missing, [path.join(appDir, 'skill', 'SKILL.md')])
  const registry = JSON.parse(await fs.readFile(path.join(appDir, 'agents.json'), 'utf8'))
  assert.deepEqual(registry, [...result])
})
