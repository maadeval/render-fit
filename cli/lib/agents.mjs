import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { placeFileAtomic, writeFileAtomic } from './download.mjs'
import { resolveAppDir } from './tools.mjs'

export const SKILL_TARGETS = [
  ['.agents', 'skills', 'render-fit', 'SKILL.md'],
  ['.claude', 'skills', 'render-fit', 'SKILL.md'],
  ['.pi', 'agent', 'skills', 'render-fit', 'SKILL.md'],
  ['.config', 'opencode', 'skills', 'render-fit', 'SKILL.md'],
  ['.gemini', 'skills', 'render-fit', 'SKILL.md'],
]

export const COMMAND_TARGETS = [
  {
    source: ['wrappers', 'commands', 'claude-render-fit.md'],
    target: ['.claude', 'commands', 'render-fit.md'],
  },
  {
    source: ['wrappers', 'commands', 'opencode-render-fit.md'],
    target: ['.config', 'opencode', 'commands', 'render-fit.md'],
  },
  {
    source: ['wrappers', 'commands', 'gemini-render-fit.toml'],
    target: ['.gemini', 'commands', 'render-fit.toml'],
  },
  {
    source: ['wrappers', 'commands', 'pi-render-fit.md'],
    target: ['.pi', 'agent', 'prompts', 'render-fit.md'],
  },
]

async function sourceExists(file) {
  try {
    const stat = await fsp.stat(file)
    return stat.isFile()
  } catch {
    return false
  }
}

export async function registerSkills({ appDir, home = os.homedir(), env = process.env } = {}) {
  const root = appDir ? path.resolve(appDir) : resolveAppDir({ home, env })
  const userHome = path.resolve(home)
  const written = []
  const missing = []

  const skillSource = path.join(root, 'skill', 'SKILL.md')
  if (await sourceExists(skillSource)) {
    for (const parts of SKILL_TARGETS) {
      const target = path.join(userHome, ...parts)
      await placeFileAtomic(skillSource, target)
      written.push(target)
    }
  } else {
    missing.push(skillSource)
  }

  for (const mapping of COMMAND_TARGETS) {
    const source = path.join(root, ...mapping.source)
    if (!(await sourceExists(source))) {
      missing.push(source)
      continue
    }
    const target = path.join(userHome, ...mapping.target)
    await placeFileAtomic(source, target)
    written.push(target)
  }

  await writeFileAtomic(path.join(root, 'agents.json'), `${JSON.stringify(written, null, 2)}\n`)

  Object.defineProperty(written, 'missing', { value: missing, enumerable: false })
  Object.defineProperty(written, 'written', { value: written, enumerable: false })
  return written
}
