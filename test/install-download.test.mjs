import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import {
  downloadToFile,
  sha256File,
  verifySha256,
  extractArchive,
  makeTempDir,
  placeFileAtomic,
  writeFileAtomic,
} from '../cli/lib/download.mjs'

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'render-fit-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

test('sha256File hashes file content and verifySha256 rejects mismatches', async (t) => {
  const dir = await tempDir(t)
  const file = path.join(dir, 'sample.bin')
  const content = 'hello render-fit\n'
  await fs.writeFile(file, content)
  const expected = crypto.createHash('sha256').update(content).digest('hex')

  assert.equal(await sha256File(file), expected)
  await assert.doesNotReject(() => verifySha256(file, expected))
  await assert.doesNotReject(() => verifySha256(file, expected.toUpperCase()))
  await assert.rejects(() => verifySha256(file, '0'.repeat(64)), /sha256 mismatch/i)
})

test('downloadToFile copies file:// sources and creates parent directories', async (t) => {
  const dir = await tempDir(t)
  const source = path.join(dir, 'source.txt')
  const dest = path.join(dir, 'nested', 'copy.txt')
  await fs.writeFile(source, 'payload\n')

  await downloadToFile(pathToFileURL(source).href, dest)
  assert.equal(await fs.readFile(dest, 'utf8'), 'payload\n')

  await assert.rejects(downloadToFile(pathToFileURL(path.join(dir, 'missing.txt')).href, path.join(dir, 'missing.copy')))
})

test('temp dir, atomic file writes and atomic placement work', async (t) => {
  const root = await tempDir(t)
  const scratch = await makeTempDir()
  t.after(() => fs.rm(scratch, { recursive: true, force: true }))
  assert.ok(scratch.startsWith(os.tmpdir()))

  const direct = path.join(root, 'nested', 'direct.txt')
  await writeFileAtomic(direct, 'direct\n')
  assert.equal(await fs.readFile(direct, 'utf8'), 'direct\n')

  const source = path.join(root, 'source.txt')
  await fs.writeFile(source, 'moved\n')
  const dest = path.join(root, 'placed', 'placed.txt')
  await placeFileAtomic(source, dest)
  assert.equal(await fs.readFile(dest, 'utf8'), 'moved\n')
})

test('extractArchive unpacks a tar.gz archive with system tar', async (t) => {
  const dir = await tempDir(t)
  const src = path.join(dir, 'src')
  await fs.mkdir(path.join(src, 'nested'), { recursive: true })
  await fs.writeFile(path.join(src, 'nested', 'file.txt'), 'inside\n')
  await fs.writeFile(path.join(src, 'top.txt'), 'top\n')
  const archive = path.join(dir, 'archive.tar.gz')
  const tar = spawnSync('tar', ['-czf', archive, '-C', src, '.'])
  assert.equal(tar.status, 0, tar.stderr?.toString())

  const out = path.join(dir, 'out')
  await extractArchive(archive, out)
  assert.equal(await fs.readFile(path.join(out, 'nested', 'file.txt'), 'utf8'), 'inside\n')
  assert.equal(await fs.readFile(path.join(out, 'top.txt'), 'utf8'), 'top\n')
})
