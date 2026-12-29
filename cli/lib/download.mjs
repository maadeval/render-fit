import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

let tempCounter = 0

function tempName(dir, name) {
  tempCounter += 1
  return path.join(dir, `.${name}.tmp-${process.pid}-${Date.now()}-${tempCounter}`)
}

export async function downloadToFile(url, dest) {
  const dir = path.dirname(dest)
  await fsp.mkdir(dir, { recursive: true })
  const temp = tempName(dir, path.basename(dest))
  try {
    if (/^https?:\/\//i.test(url)) {
      const response = await fetch(url, { redirect: 'follow' })
      if (!response.ok) {
        throw new Error(`download failed: ${url} returned HTTP ${response.status}`)
      }
      if (!response.body) {
        throw new Error(`download failed: ${url} returned an empty body`)
      }
      await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temp))
    } else if (/^file:/i.test(url)) {
      await fsp.copyFile(fileURLToPath(url), temp)
    } else {
      await fsp.copyFile(url, temp)
    }
    await fsp.rename(temp, dest)
    return dest
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

export async function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

export async function verifySha256(file, expected) {
  const wanted = String(expected || '').trim().toLowerCase()
  const actual = await sha256File(file)
  if (!wanted || actual !== wanted) {
    throw new Error(`sha256 mismatch for ${file}: expected ${wanted || '<empty>'}, got ${actual}`)
  }
  return actual
}

export async function extractArchive(archive, destDir, { tar = 'tar' } = {}) {
  await fsp.mkdir(destDir, { recursive: true })
  const result = spawnSync(tar, ['-xf', archive, '-C', destDir], { encoding: 'utf8' })
  if (result.error) {
    throw new Error(`failed to run ${tar} to extract ${archive}: ${result.error.message}`)
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim()
    throw new Error(`failed to extract ${archive}${detail ? `: ${detail}` : ''}`)
  }
  return destDir
}

export async function makeTempDir(prefix = 'render-fit-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix))
}

export async function writeFileAtomic(dest, data) {
  const dir = path.dirname(dest)
  await fsp.mkdir(dir, { recursive: true })
  const temp = tempName(dir, path.basename(dest))
  try {
    await fsp.writeFile(temp, data)
    await fsp.rename(temp, dest)
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

export async function placeFileAtomic(source, dest) {
  const dir = path.dirname(dest)
  await fsp.mkdir(dir, { recursive: true })
  const temp = tempName(dir, path.basename(dest))
  try {
    await fsp.copyFile(source, temp)
    const stat = await fsp.stat(source)
    await fsp.chmod(temp, stat.mode & 0o777).catch(() => {})
    await fsp.rename(temp, dest)
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

export async function replaceDirAtomic(staging, target) {
  const parent = path.dirname(target)
  await fsp.mkdir(parent, { recursive: true })
  const backup = tempName(parent, `${path.basename(target)}.backup`)
  let hadOld = false
  try {
    await fsp.access(target)
    hadOld = true
  } catch {}
  if (hadOld) await fsp.rename(target, backup)
  try {
    await fsp.rename(staging, target)
  } catch (error) {
    if (hadOld) await fsp.rename(backup, target).catch(() => {})
    throw error
  }
  if (hadOld) await fsp.rm(backup, { recursive: true, force: true }).catch(() => {})
  return target
}
