import os from 'node:os'

import { checkTools, ensureTools } from '../lib/tools.mjs'
import { registerSkills } from '../lib/agents.mjs'
import { resolveAppDir } from '../lib/version.mjs'

function logError(message) {
  process.stderr.write(`[render-fit] ${message}\n`)
}

function usage() {
  return [
    'Usage: render-fit doctor [--json] [--install]',
    '',
    '  --json     print only the JSON status object',
    '  --install  install missing tools and register skill/command files',
  ].join('\n')
}

function formatStatus(status) {
  const names = ['node', 'uv', 'python', 'blender', 'web']
  return names.map((name) => {
    const entry = status[name]
    const state = entry.ok ? 'ok' : 'not ok'
    const details = []
    if (entry.path) details.push(entry.path)
    if (name === 'blender' && entry.version) details.push(entry.version)
    return `[render-fit] ${name}: ${state}${details.length ? ` (${details.join(', ')})` : ''}`
  })
}

export async function run(argv = [], options = {}) {
  let json = false
  let install = false
  for (const arg of argv) {
    if (arg === '--json') json = true
    else if (arg === '--install') install = true
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(`${usage()}\n`)
      return 0
    } else {
      logError(`doctor: unknown option: ${arg}`)
      return 2
    }
  }

  const appDir = options.appDir || resolveAppDir()
  const home = options.home || os.homedir()
  const env = options.env || process.env
  const log = (message) => logError(message)

  try {
    let status
    if (install) {
      status = await ensureTools({ appDir, home, env, log })
      const registered = await registerSkills({ appDir, home, env })
      for (const source of registered.missing) {
        log(`doctor: missing source: ${source}`)
      }
      log(`registered ${registered.length} skill/command files`)
    } else {
      status = checkTools({ appDir, home, env })
    }

    const ok = ['node', 'uv', 'python', 'blender', 'web'].every((name) => status[name]?.ok)
    if (json) {
      process.stdout.write(`${JSON.stringify(status)}\n`)
    } else {
      for (const line of formatStatus(status)) process.stdout.write(`${line}\n`)
      if (install && ok) process.stdout.write('[render-fit] all tools are ready\n')
    }
    return ok ? 0 : 1
  } catch (error) {
    logError(`doctor failed: ${error.message}`)
    return 1
  }
}
