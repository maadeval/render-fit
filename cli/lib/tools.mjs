import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import {
  downloadToFile,
  extractArchive,
  makeTempDir,
  placeFileAtomic,
  replaceDirAtomic,
  sha256File,
  verifySha256,
  writeFileAtomic,
} from './download.mjs'

export const TOOL_PINS = {
  python: '3.13',
  node: {
    version: '26.15.1',
    major: 26,
    lts: 'Lithium',
    platforms: {
      'darwin-arm64': {
        url: 'https://nodejs.org/dist/v26.15.1/node-v26.15.1-darwin-arm64.tar.gz',
        sha256: '61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515',
        archive: 'tar.gz',
      },
      'darwin-x64': {
        url: 'https://nodejs.org/dist/v26.15.1/node-v26.15.1-darwin-x64.tar.gz',
        sha256: 'e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32',
        archive: 'tar.gz',
      },
      'linux-arm64': {
        url: 'https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-arm64.tar.gz',
        sha256: '445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5',
        archive: 'tar.gz',
      },
      'linux-x64': {
        url: 'https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-x64.tar.gz',
        sha256: '1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd',
        archive: 'tar.gz',
      },
      'win32-arm64': {
        url: 'https://nodejs.org/dist/v26.15.1/node-v26.15.1-win-arm64.zip',
        sha256: '41319cc1ed09ff2ec785fcc23343867d03e9479c5ebed3546a7fa50fb220729a',
        archive: 'zip',
      },
      'win32-x64': {
        url: 'https://nodejs.org/dist/v26.15.1/node-v26.15.1-win-x64.zip',
        sha256: 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e',
        archive: 'zip',
      },
    },
  },
  uv: {
    version: '0.14.0',
    platforms: {
      'darwin-arm64': {
        url: 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-aarch64-apple-darwin.tar.gz',
        sha256: '9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1',
        archive: 'tar.gz',
      },
      'darwin-x64': {
        url: 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-apple-darwin.tar.gz',
        sha256: '07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45',
        archive: 'tar.gz',
      },
      'linux-arm64': {
        url: 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-aarch64-unknown-linux-gnu.tar.gz',
        sha256: '8c02faed8eca1fba99194a9ee56c4795ff78d894bb28559cc2898257d7a88fef',
        archive: 'tar.gz',
      },
      'linux-x64': {
        url: 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz',
        sha256: '5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9',
        archive: 'tar.gz',
      },
      'win32-arm64': {
        url: 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-aarch64-pc-windows-msvc.zip',
        sha256: '8499027486706f43a068b484e8ff22cc2eafe84d9207da46de848832544ff404',
        archive: 'zip',
      },
      'win32-x64': {
        url: 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip',
        sha256: '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f',
        archive: 'zip',
      },
    },
  },
  blender: {
    version: '5.3.1',
    series: '5.3',
    platforms: {
      'darwin-arm64': {
        url: 'https://download.blender.org/release/Blender5.3/blender-5.3.1-macos-arm64.dmg',
        sha256: '06033f8b57a87dc29cd93ad0046cb9b8aabfdcc7f03414bf31d652670da7288f',
        archive: 'dmg',
      },
      'linux-x64': {
        url: 'https://download.blender.org/release/Blender5.3/blender-5.3.1-linux-x64.tar.xz',
        sha256: '32949925325bb85ee4273ea4c05841aa7abad81c5549c1543409f6824bc182fe',
        archive: 'tar.xz',
      },
      'win32-arm64': {
        url: 'https://download.blender.org/release/Blender5.3/blender-5.3.1-windows-arm64.zip',
        sha256: '0519b2b280885396e6a509defa1262b43216243bc89a10c0b6c0c6959a61fbc2',
        archive: 'zip',
      },
      'win32-x64': {
        url: 'https://download.blender.org/release/Blender5.3/blender-5.3.1-windows-x64.zip',
        sha256: '7545c1e6e505297e8ba63d2cd6939daeba6c90c91946a8f6b7ef741e334b8005',
        archive: 'zip',
      },
    },
  },
}

export function pinFor(tool, platform = process.platform, arch = process.arch) {
  const entry = TOOL_PINS[tool]?.platforms?.[`${platform}-${arch}`]
  if (!entry) return null
  return { ...entry, version: TOOL_PINS[tool].version }
}

export function parseVersion(text) {
  if (!text) return null
  const match = String(text).match(/(\d+)\.(\d+)\.(\d+)/)
  if (!match) return null
  return {
    version: `${match[1]}.${match[2]}.${match[3]}`,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  }
}

export function parseNodeVersion(text) {
  const match = String(text || '').trim().match(/^v?(\d+\.\d+\.\d+)/)
  return match ? parseVersion(match[1]) : null
}

export function parseUvVersion(text) {
  const match = String(text || '').match(/\buv\s+(\d+\.\d+\.\d+)/i)
  return match ? parseVersion(match[1]) : null
}

export function parseBlenderVersion(text) {
  const match = String(text || '').match(/\bBlender\s+(\d+\.\d+\.\d+)/i)
  return match ? parseVersion(match[1]) : null
}

export function parseToolVersion(tool, text) {
  if (tool === 'node') return parseNodeVersion(text)
  if (tool === 'uv') return parseUvVersion(text)
  if (tool === 'blender') return parseBlenderVersion(text)
  return null
}

export function toolMatchesPin(tool, text) {
  const parsed = parseToolVersion(tool, text)
  if (!parsed) return false
  if (tool === 'node') return parsed.major >= TOOL_PINS.node.major
  if (tool === 'uv') return parsed.version === TOOL_PINS.uv.version
  if (tool === 'blender') return parsed.version === TOOL_PINS.blender.version
  return false
}

export function toolReuseDecision(tool, text) {
  if (!text || !String(text).trim()) return { reuse: false, reason: 'missing', version: null }
  const parsed = parseToolVersion(tool, text)
  if (!parsed) return { reuse: false, reason: 'unparseable', version: null }
  const reuse = toolMatchesPin(tool, text)
  return { reuse, reason: reuse ? 'match' : 'version-mismatch', version: parsed.version }
}

export function resolveAppDir({
  appDir,
  home = os.homedir(),
  env = process.env,
  platform = process.platform,
} = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix
  if (appDir) return p.resolve(appDir)
  if (env?.RENDER_FIT_HOME) return p.resolve(env.RENDER_FIT_HOME)
  const userHome = home || (platform === 'win32' ? env?.USERPROFILE : env?.HOME) || os.homedir()
  if (platform === 'win32') {
    const local = env?.LOCALAPPDATA || p.join(userHome, 'AppData', 'Local')
    return p.join(local, 'render-fit')
  }
  return p.join(userHome, '.local', 'render-fit')
}

function resolveToolDirs({ appDir, home, env = process.env, platform = process.platform, arch = process.arch } = {}) {
  const root = resolveAppDir({ appDir, home, env, platform })
  const p = platform === 'win32' ? path.win32 : path.posix
  const toolsDir = p.join(root, 'tools')
  const nodeDir = p.join(toolsDir, 'node')
  const uvDir = p.join(toolsDir, 'uv')
  const blenderDir = p.join(toolsDir, 'blender')
  const venvDir = p.join(root, '.venv')
  const venvPython = platform === 'win32'
    ? p.join(venvDir, 'Scripts', 'python.exe')
    : p.join(venvDir, 'bin', 'python')
  return {
    appDir: root,
    home,
    env,
    platform,
    arch,
    toolsDir,
    nodeDir,
    nodeBin: platform === 'win32' ? p.join(nodeDir, 'node.exe') : p.join(nodeDir, 'bin', 'node'),
    uvDir,
    uvBin: p.join(uvDir, platform === 'win32' ? 'uv.exe' : 'uv'),
    blenderDir,
    venvDir,
    venvPython,
    requirements: p.join(root, 'requirements.txt'),
    nodeModules: p.join(root, 'node_modules'),
    packageJson: p.join(root, 'package.json'),
    packageLock: p.join(root, 'package-lock.json'),
    webDir: p.join(root, 'web'),
    webDist: p.join(root, 'web', 'dist'),
  }
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function isDir(dir) {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function findOnPath(name, env = process.env, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix
  const pathValue = env?.PATH ?? env?.Path ?? env?.path ?? ''
  if (!pathValue) return null
  const delimiter = platform === 'win32' ? ';' : ':'
  const extensions = platform === 'win32'
    ? ['.exe', '.cmd', '.bat', '']
    : ['']
  for (const entry of String(pathValue).split(delimiter)) {
    if (!entry) continue
    for (const extension of extensions) {
      const candidate = p.join(entry, name.endsWith(extension) ? name : `${name}${extension}`)
      if (isFile(candidate)) return candidate
    }
  }
  return null
}

function runCapture(file, args, { cwd, env = process.env, timeout = 30000, platform = process.platform } = {}) {
  const shell = platform === 'win32' && /\.(cmd|bat)$/i.test(file)
  const command = shell && /\s/.test(file) ? `"${file}"` : file
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    shell,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return {
    ok: !result.error && result.status === 0,
    status: result.status ?? (result.error ? 1 : 0),
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error || null,
  }
}

function toolCandidates(tool, dirs) {
  const p = dirs.platform === 'win32' ? path.win32 : path.posix
  const list = []
  if (tool === 'node') {
    list.push(dirs.nodeBin)
    const onPath = findOnPath('node', dirs.env, dirs.platform)
    if (onPath) list.push(onPath)
  } else if (tool === 'uv') {
    list.push(dirs.uvBin)
    const onPath = findOnPath('uv', dirs.env, dirs.platform)
    if (onPath) list.push(onPath)
  } else if (tool === 'blender') {
    if (dirs.env?.BLENDER) {
      let override = dirs.env.BLENDER
      if (override.endsWith('.app')) override = p.join(override, 'Contents', 'MacOS', 'Blender')
      list.push(override)
    }
    list.push(p.join(dirs.blenderDir, dirs.platform === 'win32' ? 'blender.exe' : 'blender'))
    if (dirs.platform === 'darwin') {
      list.push(p.join(dirs.blenderDir, 'Blender.app', 'Contents', 'MacOS', 'Blender'))
    }
    const onPath = findOnPath('blender', dirs.env, dirs.platform)
    if (onPath) list.push(onPath)
    if (dirs.platform === 'darwin') list.push('/Applications/Blender.app/Contents/MacOS/Blender')
  }
  return [...new Set(list)]
}

function versionArgs(tool) {
  return ['--version']
}

function inspectTool(tool, dirs) {
  let first = null
  for (const candidate of toolCandidates(tool, dirs)) {
    if (!isFile(candidate)) continue
    let output = ''
    try {
      const result = runCapture(candidate, versionArgs(tool), {
        env: dirs.env,
        platform: dirs.platform,
        timeout: tool === 'blender' ? 60000 : 20000,
      })
      output = `${result.stdout}\n${result.stderr}`
    } catch {
      output = ''
    }
    const parsed = parseToolVersion(tool, output)
    const state = { path: candidate, version: parsed?.version ?? null }
    if (!first) first = state
    if (parsed && toolMatchesPin(tool, output)) {
      return { ok: true, ...state }
    }
  }
  return { ok: false, path: first?.path ?? null, version: first?.version ?? null }
}

function inspectPython(dirs) {
  if (!isFile(dirs.venvPython)) return { ok: false, path: null }
  const result = runCapture(
    dirs.venvPython,
    ['-I', '-c', 'import sys, openskp, numpy, PIL; assert sys.version_info[:2] == (3, 13)'],
    { env: dirs.env, platform: dirs.platform, timeout: 60000 },
  )
  return { ok: result.ok, path: dirs.venvPython }
}

const WEB_STAMP = '.render-fit-web.sha256'

function webSourceFingerprint(appDir) {
  const hash = createHash('sha256')
  const root = path.join(appDir, 'web')
  const walk = (rel) => {
    let entries
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (next === 'dist' || next === 'node_modules' || next === 'public/spaces') continue
        walk(next)
      } else if (entry.isFile()) {
        hash.update(next)
        hash.update(fs.readFileSync(path.join(root, next)))
      }
    }
  }
  walk('')
  return hash.digest('hex')
}

function inspectWeb(dirs) {
  const index = path.join(dirs.webDist, 'index.html')
  if (!isFile(index)) return { ok: false, path: null }
  let stamp = ''
  try {
    stamp = fs.readFileSync(path.join(dirs.nodeModules, WEB_STAMP), 'utf8').trim()
  } catch {
    stamp = ''
  }
  const ok = stamp && stamp === webSourceFingerprint(dirs.appDir)
  return { ok, path: ok ? dirs.webDist : null }
}

export function checkTools({ appDir, home, env = process.env, platform = process.platform, arch = process.arch } = {}) {
  const dirs = resolveToolDirs({ appDir, home, env, platform, arch })
  const node = inspectTool('node', dirs)
  const uv = inspectTool('uv', dirs)
  const python = inspectPython(dirs)
  const blender = inspectTool('blender', dirs)
  const web = inspectWeb(dirs)
  return {
    node: { ok: node.ok, path: node.path },
    uv: { ok: uv.ok, path: uv.path },
    python: { ok: python.ok, path: python.path },
    blender: { ok: blender.ok, path: blender.path, version: blender.version },
    web: { ok: web.ok, path: web.path },
  }
}

async function walkFiles(dir, predicate, results = []) {
  let entries
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return results
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      await walkFiles(full, predicate, results)
    } else if (entry.isFile() && predicate(full, entry.name)) {
      results.push(full)
    }
  }
  return results
}

async function copyDirContents(source, dest) {
  await fsp.mkdir(dest, { recursive: true })
  const entries = await fsp.readdir(source, { withFileTypes: true })
  for (const entry of entries) {
    await fsp.cp(path.join(source, entry.name), path.join(dest, entry.name), {
      recursive: true,
      force: true,
      verbatimSymlinks: true,
    })
  }
}

async function safestChmod(file, mode) {
  if (process.platform === 'win32') return
  await fsp.chmod(file, mode).catch(() => {})
}

async function installNode(pin, dirs, staging, extractDir) {
  const roots = await walkFiles(extractDir, (full, name) => {
    if (dirs.platform === 'win32') return name.toLowerCase() === 'node.exe'
    return name === 'node' && full.endsWith(path.join('bin', 'node'))
  })
  if (!roots.length) throw new Error('pinned Node archive did not contain the node executable')
  const rootDir = dirs.platform === 'win32' ? path.dirname(roots[0]) : path.dirname(path.dirname(roots[0]))
  await copyDirContents(rootDir, staging)
  await safestChmod(dirs.platform === 'win32' ? path.join(staging, 'node.exe') : path.join(staging, 'bin', 'node'), 0o755)
}

async function installUv(pin, dirs, staging, extractDir) {
  const wanted = dirs.platform === 'win32' ? 'uv.exe' : 'uv'
  const files = await walkFiles(extractDir, (full, name) => name === wanted)
  if (!files.length) throw new Error('pinned uv archive did not contain the uv binary')
  await placeFileAtomic(files[0], path.join(staging, wanted))
  await safestChmod(path.join(staging, wanted), 0o755)
}

async function installBlenderFromArchive(pin, dirs, staging, extractDir) {
  const wanted = dirs.platform === 'win32' ? 'blender.exe' : 'blender'
  const files = await walkFiles(extractDir, (full, name) => {
    if (name === wanted) return true
    if (dirs.platform === 'darwin' && name === 'Blender') return full.includes(`${path.sep}Blender.app${path.sep}`)
    return false
  })
  if (!files.length) throw new Error('pinned Blender archive did not contain the Blender binary')
  if (dirs.platform === 'darwin' && files.some((file) => file.includes(`${path.sep}Blender.app${path.sep}`))) {
    const appRoot = files.find((file) => file.includes(`${path.sep}Blender.app${path.sep}`))
    const appDir = appRoot.slice(0, appRoot.indexOf(`${path.sep}Blender.app${path.sep}`) + `${path.sep}Blender.app`.length)
    await fsp.cp(appDir, path.join(staging, 'Blender.app'), { recursive: true, force: true, verbatimSymlinks: true })
    await safestChmod(path.join(staging, 'Blender.app', 'Contents', 'MacOS', 'Blender'), 0o755)
    return
  }
  const rootDir = path.dirname(files[0])
  await copyDirContents(rootDir, staging)
  await safestChmod(path.join(staging, wanted), 0o755)
}

async function installBlenderFromDmg(archive, dirs, staging) {
  const mount = await makeTempDir('render-fit-blender-mount-')
  const args = ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, archive]
  const attach = spawnSync('hdiutil', args, { encoding: 'utf8' })
  try {
    if (attach.error) throw new Error(`failed to run hdiutil: ${attach.error.message}`)
    if (attach.status !== 0) throw new Error(`failed to mount ${archive}: ${(attach.stderr || attach.stdout || '').trim()}`)
    const entries = await fsp.readdir(mount)
    const appName = entries.find((name) => name.endsWith('.app'))
    if (!appName) throw new Error('pinned Blender dmg did not contain a .app bundle')
    await fsp.cp(path.join(mount, appName), path.join(staging, 'Blender.app'), {
      recursive: true,
      force: true,
      verbatimSymlinks: true,
    })
    await safestChmod(path.join(staging, 'Blender.app', 'Contents', 'MacOS', 'Blender'), 0o755)
  } finally {
    if (attach.status === 0) {
      spawnSync('hdiutil', ['detach', mount, '-quiet'], { encoding: 'utf8' })
    }
    await fsp.rm(mount, { recursive: true, force: true }).catch(() => {})
  }
}

async function installPortableTool(tool, dirs, { log }) {
  const pin = pinFor(tool, dirs.platform, dirs.arch)
  if (!pin) throw new Error(`no ${tool} build is pinned for ${dirs.platform}-${dirs.arch}`)
  log(`installing ${tool} ${pin.version}`)
  const temp = await makeTempDir(`render-fit-${tool}-`)
  const target = tool === 'node' ? dirs.nodeDir : tool === 'uv' ? dirs.uvDir : dirs.blenderDir
  let staging = null
  try {
    const archiveName = path.basename(new URL(pin.url).pathname)
    const archive = path.join(temp, archiveName)
    await downloadToFile(pin.url, archive)
    await verifySha256(archive, pin.sha256)
    await fsp.mkdir(dirs.toolsDir, { recursive: true })
    staging = await fsp.mkdtemp(path.join(dirs.toolsDir, `.${tool}-staging-`))
    if (tool === 'blender' && pin.archive === 'dmg') {
      await installBlenderFromDmg(archive, dirs, staging)
    } else {
      const extractDir = path.join(temp, 'extract')
      await extractArchive(archive, extractDir)
      if (tool === 'node') await installNode(pin, dirs, staging, extractDir)
      else if (tool === 'uv') await installUv(pin, dirs, staging, extractDir)
      else await installBlenderFromArchive(pin, dirs, staging, extractDir)
    }
    await replaceDirAtomic(staging, target)
    staging = null
  } finally {
    if (staging) await fsp.rm(staging, { recursive: true, force: true }).catch(() => {})
    await fsp.rm(temp, { recursive: true, force: true }).catch(() => {})
  }
}

async function venvUsesPinnedPython(dirs) {
  if (!isFile(dirs.venvPython)) return false
  const result = runCapture(
    dirs.venvPython,
    ['-I', '-c', 'import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 13) else 1)'],
    { env: dirs.env, platform: dirs.platform, timeout: 30000 },
  )
  return result.ok
}

async function ensurePython(dirs, uvPath, { log }) {
  const desiredStamp = await sha256File(dirs.requirements).catch(() => '')
  const stampPath = path.join(dirs.venvDir, '.render-fit-requirements.sha256')
  const currentStamp = await fsp.readFile(stampPath, 'utf8').then((text) => text.trim()).catch(() => '')
  const python = inspectPython(dirs)
  if (python.ok && currentStamp === desiredStamp) return

  if (!uvPath) throw new Error('uv is not available to create the Python venv')
  const baseEnv = npmEnv(dirs, null)
  if (!(await venvUsesPinnedPython(dirs))) {
    log(`creating Python ${TOOL_PINS.python} venv`)
    const args = ['venv', '--python', TOOL_PINS.python]
    if (isDir(dirs.venvDir)) args.push('--clear')
    args.push(dirs.venvDir)
    const result = runCapture(uvPath, args, {
      cwd: dirs.appDir,
      env: baseEnv,
      platform: dirs.platform,
      timeout: 180000,
    })
    if (!result.ok) {
      throw new Error(`uv venv failed: ${(result.stderr || result.stdout || result.error?.message || '').trim()}`)
    }
  }
  if (await fsp.access(dirs.requirements).then(() => true).catch(() => false)) {
    log('installing Python requirements')
    const result = runCapture(
      uvPath,
      ['pip', 'install', '--python', dirs.venvPython, '-r', dirs.requirements],
      { cwd: dirs.appDir, env: baseEnv, platform: dirs.platform, timeout: 600000 },
    )
    if (!result.ok) {
      throw new Error(`uv pip install failed: ${(result.stderr || result.stdout || result.error?.message || '').trim()}`)
    }
  }
  await writeFileAtomic(stampPath, `${desiredStamp}\n`)
}

function npmEnv(dirs, nodePath) {
  const env = { ...dirs.env }
  const delimiter = dirs.platform === 'win32' ? ';' : ':'
  const current = env.PATH ?? env.Path ?? ''
  const nodeDir = nodePath ? path.dirname(nodePath) : null
  if (nodeDir) {
    const next = current ? `${nodeDir}${delimiter}${current}` : nodeDir
    if (dirs.platform === 'win32') {
      env.Path = next
      env.PATH = next
    } else {
      env.PATH = next
    }
  }
  return env
}

function findNpm(dirs, nodePath) {
  const p = dirs.platform === 'win32' ? path.win32 : path.posix
  if (nodePath) {
    const beside = p.join(path.dirname(nodePath), dirs.platform === 'win32' ? 'npm.cmd' : 'npm')
    if (isFile(beside)) return beside
  }
  return findOnPath('npm', dirs.env, dirs.platform)
}

async function ensureWeb(dirs, nodePath, { log }) {
  const desiredStamp = await sha256File(dirs.packageLock)
    .catch(() => sha256File(dirs.packageJson))
    .catch(() => '')
  const stampPath = path.join(dirs.nodeModules, '.render-fit-package-lock.sha256')
  const currentStamp = await fsp.readFile(stampPath, 'utf8').then((text) => text.trim()).catch(() => '')
  const distIndex = path.join(dirs.webDist, 'index.html')
  const desiredWeb = webSourceFingerprint(dirs.appDir)
  const webStampPath = path.join(dirs.nodeModules, WEB_STAMP)
  const currentWebStamp = await fsp.readFile(webStampPath, 'utf8').then((text) => text.trim()).catch(() => '')
  const needInstall = !isDir(dirs.nodeModules) || !currentStamp || currentStamp !== desiredStamp
  const needBuild = needInstall || !isFile(distIndex) || currentWebStamp !== desiredWeb
  if (!needInstall && !needBuild) return

  if (!nodePath) throw new Error('Node is not available to install and build the web viewer')
  const npm = findNpm(dirs, nodePath)
  if (!npm) throw new Error('npm was not found next to Node or on PATH')
  const env = npmEnv(dirs, nodePath)

  if (needInstall) {
    log('installing npm dependencies')
    const result = runCapture(npm, ['install'], {
      cwd: dirs.appDir,
      env,
      platform: dirs.platform,
      timeout: 900000,
    })
    if (!result.ok) {
      throw new Error(`npm install failed: ${(result.stderr || result.stdout || result.error?.message || '').trim()}`)
    }
    await writeFileAtomic(stampPath, `${desiredStamp}\n`)
  }
  if (needBuild) {
    await fsp.rm(webStampPath, { force: true })
    log('building the web viewer')
    const result = runCapture(npm, ['run', 'build'], {
      cwd: dirs.appDir,
      env,
      platform: dirs.platform,
      timeout: 600000,
    })
    if (!result.ok) {
      throw new Error(`npm run build failed: ${(result.stderr || result.stdout || result.error?.message || '').trim()}`)
    }
    await writeFileAtomic(webStampPath, `${desiredWeb}\n`)
  }
}

export async function ensureTools({
  appDir,
  home,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  log = (message) => process.stderr.write(`[render-fit] ${message}\n`),
} = {}) {
  const dirs = resolveToolDirs({ appDir, home, env, platform, arch })

  for (const tool of ['node', 'uv', 'blender']) {
    const state = inspectTool(tool, dirs)
    if (state.ok) continue
    try {
      await installPortableTool(tool, dirs, { log })
    } catch (error) {
      log(`failed to install ${tool}: ${error.message}`)
    }
  }

  const uvPath = inspectTool('uv', dirs).path
  try {
    await ensurePython(dirs, uvPath, { log })
  } catch (error) {
    log(`failed to prepare the Python venv: ${error.message}`)
  }

  const nodePath = inspectTool('node', dirs).path
  try {
    await ensureWeb(dirs, nodePath, { log })
  } catch (error) {
    log(`failed to prepare the web viewer: ${error.message}`)
  }

  return checkTools({ appDir: dirs.appDir, home, env, platform, arch })
}
