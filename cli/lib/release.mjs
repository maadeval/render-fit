// Release packaging and in-place app updates: manifest, tarball, sha256 and swap.
import { createHash } from 'node:crypto';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  MANIFEST_TIMEOUT_MS,
  fetchBytes,
  loadManifest,
  readInstalledVersion,
  resolveAppDir,
  resolveManifestUrl,
} from './version.mjs';

export const PACKED_DIRS = [
  'bin',
  'cli',
  'scripts',
  'blender',
  'web',
  'skill',
  'wrappers',
  'plugins',
  '.claude-plugin',
];
export const PACKED_FILES = [
  'install.sh',
  'install.ps1',
  'AGENTS.md',
  'package.json',
  'package-lock.json',
  'requirements.txt',
  'README.md',
];

function toPosix(rel) {
  return rel.split('\\').join('/');
}

function skippedFromPack(rel) {
  if (rel === 'web/dist' || rel.startsWith('web/dist/')) return true;
  if (rel === 'web/public/spaces' || rel.startsWith('web/public/spaces/')) return true;
  const parts = rel.split('/');
  if (parts.includes('node_modules')) return true;
  if (parts.includes('__pycache__')) return true;
  if (parts.includes('.DS_Store')) return true;
  if (rel.endsWith('.pyc')) return true;
  return false;
}

export function isPackedPath(relativePath) {
  const rel = toPosix(relativePath).replace(/^\.\//, '');
  if (!rel || rel.startsWith('/') || rel.includes('\0')) return false;
  const parts = rel.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return false;
  if (parts.some((part) => part === 'node_modules' || part === '__pycache__' || part === '.DS_Store')) return false;
  if (rel.endsWith('.pyc') || rel.includes('/__pycache__/')) return false;
  if (skippedFromPack(rel)) return false;
  if (PACKED_FILES.includes(rel)) return true;
  return PACKED_DIRS.some((dir) => rel.startsWith(`${dir}/`));
}

// --- tar.gz (ustar) helpers, no external tar dependency --------------------

function splitTarName(name) {
  if (Buffer.byteLength(name) <= 100) return { name, prefix: '' };
  for (let i = name.length - 1; i > 0; i -= 1) {
    if (name[i] !== '/') continue;
    const prefix = name.slice(0, i);
    const rest = name.slice(i + 1);
    if (Buffer.byteLength(rest) <= 100 && Buffer.byteLength(prefix) <= 155) {
      return { name: rest, prefix };
    }
  }
  throw new Error(`path too long for tar: ${name}`);
}

function tarHeader(name, size, mtime = 0) {
  const header = Buffer.alloc(512, 0);
  const { name: shortName, prefix } = splitTarName(name);
  header.write(shortName, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write(`${Math.floor(mtime).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  if (prefix) header.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i];
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

export function createTarGzBuffer(files, { mtime = 0 } = {}) {
  const chunks = [];
  for (const file of files) {
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data ?? '');
    chunks.push(tarHeader(file.name, data.length, file.mtime ?? mtime));
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks));
}

export async function writeTarGz(destPath, files) {
  const buffer = createTarGzBuffer(files);
  await mkdir(dirname(destPath), { recursive: true });
  await writeFile(destPath, buffer);
  return buffer;
}

function readCString(buffer, offset, length) {
  const slice = buffer.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

function parseOctalField(buffer) {
  const text = buffer.toString('ascii').replace(/\0/g, ' ').trim();
  if (!text) return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error(`bad archive: invalid octal field ${JSON.stringify(text)}`);
  return Number.parseInt(text, 8);
}

function normalizeTarName(name) {
  let rel = toPosix(name).replace(/^\.\//, '');
  while (rel.endsWith('/')) rel = rel.slice(0, -1);
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) {
    throw new Error(`bad archive: unsafe path ${JSON.stringify(name)}`);
  }
  const parts = rel.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`bad archive: unsafe path ${JSON.stringify(name)}`);
  }
  return rel;
}

export function parseTarGz(buffer) {
  let raw;
  try {
    raw = gunzipSync(buffer);
  } catch (err) {
    throw new Error(`bad archive: ${err.message}`);
  }
  const files = [];
  let offset = 0;
  while (offset + 512 <= raw.length) {
    const header = raw.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const storedChecksum = parseOctalField(header.subarray(148, 156));
    let computedChecksum = 0;
    for (let i = 0; i < 512; i += 1) {
      computedChecksum += i >= 148 && i < 156 ? 0x20 : header[i];
    }
    if (storedChecksum !== computedChecksum) {
      throw new Error('bad archive: invalid tar header checksum');
    }
    const name = readCString(header, 0, 100);
    const prefix = readCString(header, 345, 155);
    const size = parseOctalField(header.subarray(124, 136));
    const type = String.fromCharCode(header[156] || 48);
    const fullName = normalizeTarName(prefix ? `${prefix}/${name}` : name);
    offset += 512;
    if (!Number.isFinite(size) || size < 0 || offset + size > raw.length) {
      throw new Error(`bad archive: truncated entry ${fullName}`);
    }
    const data = Buffer.from(raw.subarray(offset, offset + size));
    offset += Math.ceil(size / 512) * 512;
    if (type === '0' || type === '\0') {
      files.push({ name: fullName, data });
    } else if (type === '5' || type === 'x' || type === 'g' || type === 'L') {
      // directories and pax metadata are ignored; regular entries carry everything we need
    } else {
      throw new Error(`bad archive: unsupported entry type ${JSON.stringify(type)} for ${fullName}`);
    }
  }
  return files;
}

export async function listTarGzEntries(archivePath) {
  const files = parseTarGz(await readFile(archivePath));
  return files.map((file) => file.name);
}

export async function unpackTarGz(archivePath, destDir) {
  const files = parseTarGz(await readFile(archivePath));
  const root = resolve(destDir);
  await mkdir(root, { recursive: true });
  for (const file of files) {
    const target = resolve(root, ...file.name.split('/'));
    if (target !== root && !target.startsWith(root + sep)) {
      throw new Error(`bad archive: unsafe path ${file.name}`);
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.data);
  }
  return files.map((file) => file.name);
}

// --- hashing and downloads --------------------------------------------------

export function sha256Buffer(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export async function sha256File(filePath) {
  return sha256Buffer(await readFile(filePath));
}

export async function verifySha256(filePath, expected) {
  const want = String(expected ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want)) {
    throw new Error(`sha256 verification failed: invalid expected hash ${JSON.stringify(expected)}`);
  }
  const actual = await sha256File(filePath);
  if (actual !== want) throw new Error(`sha256 mismatch: expected ${want}, got ${actual}`);
  return actual;
}

export function resolveTarballUrl(tarball, manifestUrl) {
  if (typeof tarball !== 'string' || !tarball.trim()) throw new Error('manifest: missing tarball');
  try {
    const parsed = new URL(tarball);
    if (['http:', 'https:', 'file:'].includes(parsed.protocol)) return parsed.href;
  } catch {
    // relative URL: resolve against the manifest URL below
  }
  return new URL(tarball, manifestUrl).href;
}

export async function downloadTarball(url, destPath, { fetchImpl, timeoutMs = 60000 } = {}) {
  const buffer = await fetchBytes(url, { fetchImpl, timeoutMs, label: 'tarball' });
  await mkdir(dirname(destPath), { recursive: true });
  await writeFile(destPath, buffer);
  return buffer;
}

// --- release packing --------------------------------------------------------

async function walkPackedDir(absDir, relDir, out) {
  const entries = await readdir(absDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const rel = `${relDir}/${entry.name}`;
    if (skippedFromPack(rel)) continue;
    const abs = join(absDir, entry.name);
    if (entry.isDirectory()) {
      await walkPackedDir(abs, rel, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
}

export async function collectAppFiles(rootDir) {
  const root = resolve(rootDir);
  const files = [];
  for (const name of PACKED_FILES) {
    const full = join(root, name);
    let info;
    try {
      info = await stat(full);
    } catch {
      throw new Error(`release: missing app file ${name}`);
    }
    if (!info.isFile()) throw new Error(`release: ${name} is not a file`);
    files.push(name);
  }
  for (const dir of PACKED_DIRS) {
    const full = join(root, dir);
    let info;
    try {
      info = await stat(full);
    } catch {
      throw new Error(`release: missing app directory ${dir}/`);
    }
    if (!info.isDirectory()) throw new Error(`release: ${dir} is not a directory`);
    await walkPackedDir(full, dir, files);
  }
  files.sort();
  return files;
}

export async function buildRelease({
  rootDir,
  distDir,
  version,
  tarballUrl,
  notes,
  tag,
} = {}) {
  const root = resolve(rootDir || process.cwd());
  let versionValue = version;
  if (!versionValue) {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    versionValue = pkg.version;
  }
  if (typeof versionValue !== 'string' || !versionValue.trim()) throw new Error('release: no version');
  versionValue = versionValue.trim();
  const relativeFiles = await collectAppFiles(root);
  const entries = [];
  for (const rel of relativeFiles) {
    entries.push({ name: rel, data: await readFile(join(root, ...rel.split('/'))) });
  }
  const outDir = resolve(distDir || join(root, 'dist'));
  const tarballPath = join(outDir, `render-fit-${versionValue}.tar.gz`);
  const buffer = createTarGzBuffer(entries);
  await mkdir(outDir, { recursive: true });
  await writeFile(tarballPath, buffer);
  const sha256 = sha256Buffer(buffer);
  const tagName = tag || `v${versionValue}`;
  const url = tarballUrl
    || `https://github.com/maadeval/render-fit/releases/download/${tagName}/render-fit-${versionValue}.tar.gz`;
  const manifest = {
    version: versionValue,
    tarball: url,
    sha256,
    notes: notes === undefined ? `render-fit ${versionValue}` : String(notes),
  };
  const manifestPath = join(outDir, 'latest.json');
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return { version: versionValue, tarballPath, manifestPath, sha256, manifest, entries: relativeFiles };
}

// --- update swap ------------------------------------------------------------

async function collectStagedPackedFiles(stagedRoot) {
  const out = [];
  async function walk(absDir, relDir) {
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = join(absDir, entry.name);
      if (entry.isDirectory()) await walk(abs, rel);
      else if (entry.isFile() && isPackedPath(rel)) out.push(rel);
    }
  }
  await walk(stagedRoot, '');
  out.sort();
  return out;
}

async function walkExistingPackedDir(absDir, relDir, out) {
  let entries;
  try {
    entries = await readdir(absDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const rel = `${relDir}/${entry.name}`;
    if (skippedFromPack(rel)) continue;
    const abs = join(absDir, entry.name);
    if (entry.isDirectory()) await walkExistingPackedDir(abs, rel, out);
    else if (entry.isFile()) out.add(rel);
  }
}

async function listExistingPackedFiles(appDir) {
  const existing = new Set();
  for (const name of PACKED_FILES) {
    const full = join(appDir, name);
    try {
      const info = await lstat(full);
      if (info.isFile() || info.isSymbolicLink()) existing.add(name);
    } catch {
      // missing root file: nothing to replace or remove
    }
  }
  for (const dir of PACKED_DIRS) {
    const full = join(appDir, dir);
    let info;
    try {
      info = await lstat(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) await walkExistingPackedDir(full, dir, existing);
  }
  return existing;
}

function tempSibling(dest, counter) {
  return `${dest}.rf-tmp-${process.pid}-${Date.now()}-${counter}`;
}

const JOURNAL = '.render-fit-update.json';
const TMP_SUFFIX = /\.rf-tmp-\d+-\d+-\d+$/;

function journalPath(root) {
  return join(root, JOURNAL);
}

async function syncDir(dir) {
  try {
    const handle = await open(dir, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // some platforms cannot fsync a directory
  }
}

async function syncFile(file) {
  try {
    const handle = await open(file, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // best effort: the data is already written
  }
}

async function writeDurable(dest, data) {
  const tmp = `${dest}.rf-tmp-${process.pid}-${Date.now()}-0`;
  const handle = await open(tmp, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(tmp, dest);
  await syncDir(dirname(dest));
}

async function removeTempSiblings(root, rel) {
  const dir = dirname(join(root, ...rel.split('/')));
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (TMP_SUFFIX.test(name)) {
      try {
        await unlink(join(dir, name));
      } catch {
        // already gone
      }
    }
  }
}

async function rollbackFrom(root, journal) {
  for (const rel of journal.backedUp ?? []) {
    const dest = join(root, ...rel.split('/'));
    await mkdir(dirname(dest), { recursive: true });
    await copyFile(join(journal.backupDir, ...rel.split('/')), dest);
    await syncFile(dest);
    await removeTempSiblings(root, rel);
  }
  for (const rel of journal.createdFiles ?? []) {
    try {
      await unlink(join(root, ...rel.split('/')));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    await removeTempSiblings(root, rel);
  }
}

async function readJournal(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// Undo a swap still on the journal: used when doctor fails after the swap and
// when an earlier update was interrupted before it could be confirmed.
export async function rollbackSwap(appDir = resolveAppDir()) {
  const root = resolve(appDir);
  const path = journalPath(root);
  const journal = await readJournal(path);
  if (!journal) return false;
  await rollbackFrom(root, journal);
  await rm(path, { force: true });
  await rm(journal.backupDir, { recursive: true, force: true });
  if (journal.workDir) await rm(journal.workDir, { recursive: true, force: true });
  return true;
}

// Forget the rollback data once the update is confirmed.
export async function finalizeSwap(appDir = resolveAppDir()) {
  const root = resolve(appDir);
  const path = journalPath(root);
  const journal = await readJournal(path);
  if (!journal) return false;
  await rm(path, { force: true });
  await rm(journal.backupDir, { recursive: true, force: true });
  if (journal.workDir) await rm(journal.workDir, { recursive: true, force: true });
  return true;
}

export async function recoverSwap(appDir = resolveAppDir()) {
  return rollbackSwap(appDir);
}

// Replace only packed app files in appDir with the staged tree, removing stale
// packed files. A journal keeps the backup until finalizeSwap; on any error
// every change is rolled back before throwing.
export async function swapIntoApp({
  stagedRoot,
  appDir,
  files,
  backupDir,
  workDir,
  copyFileImpl = copyFile,
} = {}) {
  if (!stagedRoot || !appDir || !Array.isArray(files)) {
    throw new Error('swap: stagedRoot, appDir and files are required');
  }
  const root = resolve(appDir);
  const staged = resolve(stagedRoot);
  const stagedSet = new Set(files);
  if (!stagedSet.has('package.json')) {
    throw new Error('bad archive: package.json missing from the release');
  }
  const existing = await listExistingPackedFiles(root);
  const writes = [...stagedSet].sort();
  const removals = [...existing].filter((rel) => !stagedSet.has(rel)).sort();
  const backupRoot = backupDir || join(dirname(root), `.render-fit-backup-${process.pid}-${Date.now()}`);
  await mkdir(backupRoot, { recursive: true });

  const backedUp = [];
  const createdFiles = [];
  const createdDirs = [];
  const tempFiles = [];

  for (const rel of new Set([...writes, ...removals])) {
    const dest = join(root, ...rel.split('/'));
    let info = null;
    try {
      info = await lstat(dest);
    } catch {
      // does not exist yet
    }
    if (info && (info.isFile() || info.isSymbolicLink())) {
      const backupPath = join(backupRoot, ...rel.split('/'));
      await mkdir(dirname(backupPath), { recursive: true });
      await copyFileImpl(dest, backupPath);
      await syncFile(backupPath);
      backedUp.push(rel);
    } else if (!info && stagedSet.has(rel)) {
      createdFiles.push(rel);
    }
  }
  await writeDurable(
    journalPath(root),
    JSON.stringify({ backupDir: backupRoot, workDir: workDir ? resolve(workDir) : null, backedUp, createdFiles }),
  );

  let tempCounter = 0;
  try {
    for (const rel of writes) {
      const parts = rel.split('/');
      let current = root;
      for (const part of parts.slice(0, -1)) {
        current = join(current, part);
        try {
          await lstat(current);
        } catch {
          await mkdir(current);
          createdDirs.push(current);
        }
      }
      const src = join(staged, ...parts);
      const dest = join(root, ...parts);
      tempCounter += 1;
      const tmp = tempSibling(dest, tempCounter);
      tempFiles.push(tmp);
      await copyFileImpl(src, tmp);
      await syncFile(tmp);
      await rename(tmp, dest);
      await syncDir(dirname(dest));
      const index = tempFiles.indexOf(tmp);
      if (index !== -1) tempFiles.splice(index, 1);
    }
    for (const rel of removals) {
      const dest = join(root, ...rel.split('/'));
      await unlink(dest);
      await syncDir(dirname(dest));
    }
    return { written: writes, removed: removals };
  } catch (err) {
    const problems = [];
    for (const tmp of tempFiles) {
      try {
        await unlink(tmp);
      } catch {
        // temp file may not have been created
      }
    }
    for (const rel of backedUp) {
      try {
        const dest = join(root, ...rel.split('/'));
        const backupPath = join(backupRoot, ...rel.split('/'));
        await mkdir(dirname(dest), { recursive: true });
        await copyFileImpl(backupPath, dest);
      } catch (rollbackErr) {
        problems.push(`restore ${rel}: ${rollbackErr.message}`);
      }
    }
    for (const rel of createdFiles) {
      try {
        await unlink(join(root, ...rel.split('/')));
      } catch (rollbackErr) {
        if (rollbackErr.code !== 'ENOENT') problems.push(`remove ${rel}: ${rollbackErr.message}`);
      }
    }
    createdDirs.sort((a, b) => b.length - a.length);
    for (const dir of createdDirs) {
      try {
        await rmdir(dir);
      } catch {
        // not empty or already gone
      }
    }
    if (!problems.length) await rm(journalPath(root), { force: true });
    const suffix = problems.length
      ? ` (rollback issues: ${problems.join('; ')}; journal and backup kept for the next run)`
      : '';
    throw new Error(`update swap failed: ${err.message}${suffix}`);
  }
}

export async function updateApp({
  appDir,
  manifestUrl,
  fetchImpl,
  timeoutMs = MANIFEST_TIMEOUT_MS,
  downloadTimeoutMs = 60000,
  unpackImpl = unpackTarGz,
  copyFileImpl = copyFile,
} = {}) {
  const root = resolveAppDir(appDir);
  const url = resolveManifestUrl(manifestUrl);
  const manifest = await loadManifest(url, { fetchImpl, timeoutMs });
  const tarballUrl = resolveTarballUrl(manifest.tarball, url);
  const parent = dirname(root);
  await mkdir(parent, { recursive: true });
  const workDir = await mkdtemp(join(parent, '.render-fit-update-'));
  let keepWorkDir = false;
  try {
    const archivePath = join(workDir, 'render-fit.tar.gz');
    await downloadTarball(tarballUrl, archivePath, { fetchImpl, timeoutMs: downloadTimeoutMs });
    await verifySha256(archivePath, manifest.sha256);
    const stagedRoot = join(workDir, 'staged');
    await mkdir(stagedRoot, { recursive: true });
    try {
      await unpackImpl(archivePath, stagedRoot);
    } catch (err) {
      throw new Error(`bad archive: ${err.message}`);
    }
    const stagedFiles = await collectStagedPackedFiles(stagedRoot);
    if (!stagedFiles.includes('package.json')) {
      throw new Error('bad archive: package.json missing from the release');
    }
    try {
      JSON.parse(await readFile(join(stagedRoot, 'package.json'), 'utf8'));
    } catch (err) {
      throw new Error(`bad archive: invalid package.json: ${err.message}`);
    }
    const swap = await swapIntoApp({
      stagedRoot,
      appDir: root,
      files: stagedFiles,
      backupDir: join(workDir, 'backup'),
      workDir,
      copyFileImpl,
    });
    keepWorkDir = true;
    let version = manifest.version;
    try {
      version = await readInstalledVersion(root);
    } catch {
      // keep the manifest version when package.json cannot be re-read
    }
    return { version, manifest, ...swap, workDir };
  } finally {
    if (!keepWorkDir && !(await readJournal(journalPath(root)))) {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}
