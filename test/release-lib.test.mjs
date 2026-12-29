import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  listTarGzEntries,
  recoverSwap,
  sha256File,
  sha256Buffer,
  swapIntoApp,
  updateApp,
  writeTarGz,
} from '../cli/lib/release.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UPDATE_COMMAND = pathToFileURL(join(REPO_ROOT, 'cli', 'commands', 'update.mjs')).href;
const RELEASE_SCRIPT = join(REPO_ROOT, 'scripts', 'release.mjs');

async function scratchDir(t, prefix = 'render-fit-release-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, ...rel.split('/'));
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

async function snapshotTree(root) {
  const out = {};
  async function walk(absDir, relDir) {
    const entries = await readdir(absDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const abs = join(absDir, entry.name);
      if (entry.isDirectory()) {
        out[rel] = '<dir>';
        await walk(abs, rel);
      } else if (entry.isFile()) {
        out[rel] = await readFile(abs, 'utf8');
      } else {
        out[rel] = '<other>';
      }
    }
  }
  await walk(root, '');
  return out;
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function baseEnv(extra = {}) {
  const env = { ...process.env };
  delete env.RENDER_FIT_HOME;
  delete env.RENDER_FIT_MANIFEST_URL;
  delete env.RENDER_FIT_NO_INSTALL;
  delete env.DOCTOR_MARKER;
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function runUpdateCommand(args, env) {
  const source = `const { run } = await import(${JSON.stringify(UPDATE_COMMAND)}); process.exitCode = await run(${JSON.stringify(args)});`;
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (exitCode, signal) => resolvePromise({ exitCode, signal, stdout, stderr }));
  });
}

function runProcess(command, args, options = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd: options.cwd || REPO_ROOT,
      env: options.env || process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (exitCode, signal) => resolvePromise({ exitCode, signal, stdout, stderr }));
  });
}

async function makeReleaseFixture(root, version = '1.2.3') {
  const files = {
    'package.json': JSON.stringify({ name: 'render-fit', version, type: 'module' }, null, 2),
    'package-lock.json': '{"lockfileVersion":3}\n',
    'requirements.txt': 'numpy\n',
    'README.md': '# render-fit\n',
    'AGENTS.md': '# agents pointer\n',
    'install.sh': '#!/bin/sh\necho install\n',
    'install.ps1': 'Write-Host install\n',
    'bin/render-fit.mjs': '#!/usr/bin/env node\nconsole.log("render-fit");\n',
    'cli/main.mjs': '// main\n',
    'cli/lib/foo.mjs': 'export const foo = 1;\n',
    'scripts/tool.py': 'print("tool")\n',
    'blender/build.py': '# blender build\n',
    'web/index.html': '<html>render-fit</html>\n',
    'web/src/app.js': 'console.log("app");\n',
    'web/dist/index.html': '<html>built output</html>\n',
    'web/public/spaces/house/space.json': '{"name":"house"}\n',
    'skill/SKILL.md': '---\nname: render-fit\n---\n',
    'wrappers/commands/claude-render-fit.md': 'command\n',
    'plugins/render-fit/.claude-plugin/plugin.json': '{"name":"render-fit"}\n',
    '.claude-plugin/marketplace.json': '{"name":"render-fit-marketplace"}\n',
    'dist/previous-release.tar.gz': 'old artifact\n',
    'spaces/house.json': '{"name":"house"}\n',
    '.venv/bin/python': 'venv\n',
    'node_modules/pkg/index.js': 'module\n',
    'tools/uv': 'uv\n',
    'work/job/log.txt': 'work\n',
  };
  await writeTree(root, files);
  return files;
}

async function makeAppFixture(root, version, overrides = {}) {
  const skillPath = join(root, 'home', '.claude', 'skills', 'render-fit', 'SKILL.md');
  const files = {
    'package.json': JSON.stringify({ name: 'render-fit', version, type: 'module' }, null, 2),
    'package-lock.json': '{"lock":' + JSON.stringify(version) + '}\n',
    'requirements.txt': 'numpy\n',
    'README.md': `readme ${version}\n`,
    'AGENTS.md': '# agents\n',
    'install.sh': '#!/bin/sh\necho old\n',
    'install.ps1': 'Write-Host old\n',
    'bin/render-fit.mjs': '// old bin\n',
    'cli/lib/foo.mjs': 'export const foo = "old";\n',
    'cli/old.mjs': '// stale file to remove\n',
    'scripts/tool.py': 'print("old")\n',
    'blender/build.py': '# old blender\n',
    'web/index.html': '<html>old</html>\n',
    'web/src/app.js': 'console.log("old");\n',
    'web/dist/index.html': '<html>built output stays</html>\n',
    'web/public/spaces/house/space.json': '{"name":"house","kept":true}\n',
    'skill/SKILL.md': 'old skill\n',
    'wrappers/commands/claude-render-fit.md': 'old command\n',
    'plugins/render-fit/.claude-plugin/plugin.json': '{"name":"render-fit","version":"old"}\n',
    '.claude-plugin/marketplace.json': '{"old":true}\n',
    '.venv/bin/python': 'venv-python\n',
    'node_modules/pkg/index.js': 'node-module\n',
    'tools/uv': 'uv-binary\n',
    'work/job/tmp.txt': 'work-data\n',
    'spaces/house.json': '{"name":"house"}\n',
    'agents.json': JSON.stringify({ skills: { claude: skillPath } }, null, 2),
    'render-fit': '#!/bin/sh\nexec node "$(dirname "$0")/bin/render-fit.mjs" "$@"\n',
    ...overrides,
  };
  await writeTree(root, files);
  return { files, skillPath };
}

function makeNewReleaseFiles(version, overrides = {}) {
  return {
    'package.json': JSON.stringify({ name: 'render-fit', version, type: 'module' }, null, 2),
    'package-lock.json': '{"lock":' + JSON.stringify(version) + '}\n',
    'requirements.txt': 'numpy\nrich\n',
    'README.md': `readme ${version}\n`,
    'AGENTS.md': '# agents new\n',
    'install.sh': '#!/bin/sh\necho new\n',
    'install.ps1': 'Write-Host new\n',
    'bin/render-fit.mjs': '// new bin\n',
    'cli/lib/foo.mjs': 'export const foo = "new";\n',
    'cli/new.mjs': '// added file\n',
    'scripts/tool.py': 'print("new")\n',
    'blender/build.py': '# new blender\n',
    'web/index.html': '<html>new</html>\n',
    'web/src/app.js': 'console.log("new");\n',
    'skill/SKILL.md': 'new skill\n',
    'wrappers/commands/claude-render-fit.md': 'new command\n',
    'plugins/render-fit/.claude-plugin/plugin.json': '{"name":"render-fit","version":"new"}\n',
    '.claude-plugin/marketplace.json': '{"new":true}\n',
    ...overrides,
  };
}

async function writeManifest(tarPath, destPath, manifest) {
  const sha256 = manifest.sha256 || await sha256File(tarPath);
  const body = {
    version: manifest.version,
    tarball: manifest.tarball || pathToFileURL(tarPath).href,
    sha256,
    notes: manifest.notes || `release ${manifest.version}`,
  };
  await writeFile(destPath, JSON.stringify(body, null, 2));
  return { ...body, url: pathToFileURL(destPath).href };
}

async function makeReleaseTar(tarPath, version, overrides = {}) {
  const files = makeNewReleaseFiles(version, overrides);
  const entries = Object.keys(files).sort().map((name) => ({ name, data: files[name] }));
  await writeTarGz(tarPath, entries);
  return { files, entries };
}

test('release script packs app files, prints sha256 and writes matching manifest', async (t) => {
  const scratch = await scratchDir(t);
  const rootDir = join(scratch, 'repo');
  const distDir = join(scratch, 'dist');
  await makeReleaseFixture(rootDir, '1.2.3');

  const result = await runProcess(process.execPath, [RELEASE_SCRIPT, '--root', rootDir, '--dist', distDir]);
  assert.equal(result.exitCode, 0, result.stderr);

  const tarballMatch = result.stdout.match(/^\[release\] tarball: (.+)$/m);
  const shaMatch = result.stdout.match(/^\[release\] sha256: ([0-9a-f]{64})$/m);
  assert.ok(tarballMatch, result.stdout);
  assert.ok(shaMatch, result.stdout);
  const printedManifest = JSON.parse(result.stdout.trim().split('\n').at(-1));

  const expectedTarPath = join(distDir, 'render-fit-1.2.3.tar.gz');
  assert.equal(tarballMatch[1].trim(), expectedTarPath);
  assert.equal(await exists(expectedTarPath), true);
  assert.equal(shaMatch[1], await sha256File(expectedTarPath));
  assert.equal(printedManifest.sha256, shaMatch[1]);
  assert.equal(printedManifest.version, '1.2.3');
  assert.equal(
    printedManifest.tarball,
    'https://github.com/maadeval/render-fit/releases/download/v1.2.3/render-fit-1.2.3.tar.gz',
  );
  assert.equal(typeof printedManifest.notes, 'string');

  const manifestOnDisk = JSON.parse(await readFile(join(distDir, 'latest.json'), 'utf8'));
  assert.deepEqual(manifestOnDisk, printedManifest);

  const entries = await listTarGzEntries(expectedTarPath);
  const expected = [
    'bin/render-fit.mjs',
    'cli/main.mjs',
    'cli/lib/foo.mjs',
    'scripts/tool.py',
    'blender/build.py',
    'web/index.html',
    'web/src/app.js',
    'skill/SKILL.md',
    'wrappers/commands/claude-render-fit.md',
    'plugins/render-fit/.claude-plugin/plugin.json',
    '.claude-plugin/marketplace.json',
    'install.sh',
    'install.ps1',
    'AGENTS.md',
    'package.json',
    'package-lock.json',
    'requirements.txt',
    'README.md',
  ];
  for (const rel of expected) assert.ok(entries.includes(rel), `missing ${rel}`);
  const excluded = [
    'web/dist/index.html',
    'web/public/spaces/house/space.json',
    'dist/previous-release.tar.gz',
    'spaces/house.json',
    '.venv/bin/python',
    'node_modules/pkg/index.js',
    'tools/uv',
    'work/job/log.txt',
  ];
  for (const rel of excluded) assert.ok(!entries.includes(rel), `unexpected ${rel}`);
});

test('update swaps packed files, removes stale ones and preserves dirs and files', async (t) => {
  const scratch = await scratchDir(t);
  const appDir = join(scratch, 'app');
  const { skillPath } = await makeAppFixture(appDir, '0.1.0');
  const tarPath = join(scratch, 'render-fit-0.2.0.tar.gz');
  await makeReleaseTar(tarPath, '0.2.0');
  const manifest = await writeManifest(tarPath, join(scratch, 'latest.json'), { version: '0.2.0' });

  const before = await snapshotTree(appDir);
  const result = await runUpdateCommand([], baseEnv({
    RENDER_FIT_HOME: appDir,
    RENDER_FIT_MANIFEST_URL: manifest.url,
    RENDER_FIT_NO_INSTALL: '1',
  }));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /\[render-fit\] updated to 0\.2\.0/);
  assert.match(result.stdout, new RegExp(`\\[render-fit\\] SKILL\\.md: ${skillPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

  const pkg = JSON.parse(await readFile(join(appDir, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '0.2.0');
  assert.equal(await readFile(join(appDir, 'cli', 'lib', 'foo.mjs'), 'utf8'), 'export const foo = "new";\n');
  assert.equal(await readFile(join(appDir, 'cli', 'new.mjs'), 'utf8'), '// added file\n');
  assert.equal(await exists(join(appDir, 'cli', 'old.mjs')), false);
  assert.equal(await readFile(join(appDir, 'README.md'), 'utf8'), 'readme 0.2.0\n');
  assert.deepEqual(await readFile(join(appDir, 'skill', 'SKILL.md'), 'utf8'), 'new skill\n');

  for (const preserved of [
    '.venv/bin/python',
    'node_modules/pkg/index.js',
    'tools/uv',
    'work/job/tmp.txt',
    'spaces/house.json',
    'web/dist/index.html',
    'web/public/spaces/house/space.json',
    'agents.json',
    'render-fit',
  ]) {
    assert.equal(
      await readFile(join(appDir, ...preserved.split('/')), 'utf8'),
      before[preserved],
      `${preserved} should be preserved`,
    );
  }
  assert.deepEqual((await readdir(scratch)).filter((name) => name.startsWith('.render-fit-update-')), []);
});

test('sha256 mismatch rejects the update and leaves the app dir untouched', async (t) => {
  const scratch = await scratchDir(t);
  const appDir = join(scratch, 'app');
  await makeAppFixture(appDir, '0.1.0');
  const tarPath = join(scratch, 'render-fit-0.2.0.tar.gz');
  await makeReleaseTar(tarPath, '0.2.0');
  const manifest = await writeManifest(tarPath, join(scratch, 'latest.json'), {
    version: '0.2.0',
    sha256: '0'.repeat(64),
  });

  const before = await snapshotTree(appDir);
  const result = await runUpdateCommand([], baseEnv({
    RENDER_FIT_HOME: appDir,
    RENDER_FIT_MANIFEST_URL: manifest.url,
    RENDER_FIT_NO_INSTALL: '1',
  }));
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /sha256 mismatch/);
  assert.deepEqual(await snapshotTree(appDir), before);
  assert.deepEqual((await readdir(scratch)).filter((name) => name.startsWith('.render-fit-update-')), []);
});

test('bad archive rejects the update and leaves the app dir untouched', async (t) => {
  const scratch = await scratchDir(t);
  const appDir = join(scratch, 'app');
  await makeAppFixture(appDir, '0.1.0');
  const tarPath = join(scratch, 'broken.tar.gz');
  const garbage = Buffer.from('definitely not a gzip archive');
  await writeFile(tarPath, garbage);
  const manifest = await writeManifest(tarPath, join(scratch, 'latest.json'), {
    version: '0.2.0',
    sha256: sha256Buffer(garbage),
  });

  const before = await snapshotTree(appDir);
  const result = await runUpdateCommand([], baseEnv({
    RENDER_FIT_HOME: appDir,
    RENDER_FIT_MANIFEST_URL: manifest.url,
    RENDER_FIT_NO_INSTALL: '1',
  }));
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /bad archive/);
  assert.deepEqual(await snapshotTree(appDir), before);
  assert.deepEqual((await readdir(scratch)).filter((name) => name.startsWith('.render-fit-update-')), []);
});

test('download failure leaves the app dir untouched', async (t) => {
  const scratch = await scratchDir(t);
  const appDir = join(scratch, 'app');
  await makeAppFixture(appDir, '0.1.0');
  const manifestPath = join(scratch, 'latest.json');
  await writeFile(manifestPath, JSON.stringify({
    version: '0.2.0',
    tarball: pathToFileURL(join(scratch, 'missing.tar.gz')).href,
    sha256: '1'.repeat(64),
    notes: 'missing tarball',
  }));

  const before = await snapshotTree(appDir);
  const result = await runUpdateCommand([], baseEnv({
    RENDER_FIT_HOME: appDir,
    RENDER_FIT_MANIFEST_URL: pathToFileURL(manifestPath).href,
    RENDER_FIT_NO_INSTALL: '1',
  }));
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /update failed/);
  assert.deepEqual(await snapshotTree(appDir), before);
  assert.deepEqual((await readdir(scratch)).filter((name) => name.startsWith('.render-fit-update-')), []);
});

test('a write error during the swap rolls back every change', async (t) => {
  const scratch = await scratchDir(t);
  const appDir = join(scratch, 'app');
  const stagedRoot = join(scratch, 'staged');
  await writeTree(appDir, {
    'package.json': JSON.stringify({ version: '0.1.0' }) + '\n',
    'cli/a.mjs': 'old a\n',
    'cli/b.mjs/keep.txt': 'keep\n',
  });
  await writeTree(stagedRoot, {
    'package.json': JSON.stringify({ version: '0.2.0' }) + '\n',
    'cli/a.mjs': 'new a\n',
    'cli/b.mjs': 'new b\n',
  });

  const before = await snapshotTree(appDir);
  await assert.rejects(
    swapIntoApp({
      stagedRoot,
      appDir,
      files: ['cli/a.mjs', 'cli/b.mjs', 'package.json'],
      backupDir: join(scratch, 'backup'),
    }),
    /update swap failed/,
  );
  assert.deepEqual(await snapshotTree(appDir), before);
});

test('updateApp accepts an injected unpack implementation and keeps the app intact on failure', async (t) => {
  const scratch = await scratchDir(t);
  const appDir = join(scratch, 'app');
  await makeAppFixture(appDir, '0.1.0');
  const tarPath = join(scratch, 'render-fit-0.2.0.tar.gz');
  await makeReleaseTar(tarPath, '0.2.0');
  const manifest = await writeManifest(tarPath, join(scratch, 'latest.json'), { version: '0.2.0' });

  const before = await snapshotTree(appDir);
  await assert.rejects(
    updateApp({
      appDir,
      manifestUrl: manifest.url,
      unpackImpl: async () => {
        throw new Error('injected unpack failure');
      },
    }),
    /bad archive: injected unpack failure/,
  );
  assert.deepEqual(await snapshotTree(appDir), before);
  assert.deepEqual((await readdir(scratch)).filter((name) => name.startsWith('.render-fit-update-')), []);
});

test('update runs doctor --install in the new install and prints refreshed SKILL.md paths', async (t) => {
  const scratch = await scratchDir(t);
  const appDir = join(scratch, 'app');
  await makeAppFixture(appDir, '0.1.0');
  const marker = join(scratch, 'doctor-marker.txt');
  const doctorSkillPath = join(scratch, 'home', '.codex', 'skills', 'render-fit', 'SKILL.md');
  const doctorBin = [
    "import { writeFileSync } from 'node:fs';",
    'writeFileSync(process.env.DOCTOR_MARKER, process.argv.slice(2).join(" ") + "|" + process.env.RENDER_FIT_UPDATE_CHILD);',
    `console.log("[doctor] ${doctorSkillPath}");`,
    '',
  ].join('\n');
  const tarPath = join(scratch, 'render-fit-0.2.0.tar.gz');
  await makeReleaseTar(tarPath, '0.2.0', {
    'bin/render-fit.mjs': doctorBin,
    'package.json': JSON.stringify({ name: 'render-fit', version: '0.2.0', type: 'module' }, null, 2),
  });
  const manifest = await writeManifest(tarPath, join(scratch, 'latest.json'), { version: '0.2.0' });

  const result = await runUpdateCommand([], baseEnv({
    RENDER_FIT_HOME: appDir,
    RENDER_FIT_MANIFEST_URL: manifest.url,
    DOCTOR_MARKER: marker,
  }));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readFile(marker, 'utf8'), 'doctor --install|1');
  assert.match(result.stdout, /\[render-fit\] updated to 0\.2\.0/);
  assert.match(result.stdout, new RegExp(doctorSkillPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('a failing doctor after the swap rolls the installed files back', async (t) => {
  const scratch = await scratchDir(t);
  const appDir = join(scratch, 'app');
  await makeAppFixture(appDir, '0.1.0');
  const tarPath = join(scratch, 'render-fit-0.2.0.tar.gz');
  await makeReleaseTar(tarPath, '0.2.0', {
    'bin/render-fit.mjs': 'process.exit(1);\n',
    'package.json': JSON.stringify({ name: 'render-fit', version: '0.2.0', type: 'module' }, null, 2),
  });
  const manifest = await writeManifest(tarPath, join(scratch, 'latest.json'), { version: '0.2.0' });

  const before = await snapshotTree(appDir);
  const result = await runUpdateCommand([], baseEnv({
    RENDER_FIT_HOME: appDir,
    RENDER_FIT_MANIFEST_URL: manifest.url,
  }));
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /left untouched/);
  assert.deepEqual(await snapshotTree(appDir), before);
  assert.deepEqual((await readdir(scratch)).filter((name) => name.startsWith('.render-fit-update-')), []);
});

test('an interrupted swap is rolled back on the next command', async (t) => {
  const scratch = await scratchDir(t);
  const appDir = join(scratch, 'app');
  const stagedRoot = join(scratch, 'staged');
  await writeTree(appDir, {
    'package.json': JSON.stringify({ version: '0.1.0' }) + '\n',
    'cli/a.mjs': 'old a\n',
  });
  await writeTree(stagedRoot, {
    'package.json': JSON.stringify({ version: '0.2.0' }) + '\n',
    'cli/a.mjs': 'new a\n',
    'cli/new.mjs': 'new file\n',
  });

  const before = await snapshotTree(appDir);
  await swapIntoApp({
    stagedRoot,
    appDir,
    files: ['cli/a.mjs', 'cli/new.mjs', 'package.json'],
    backupDir: join(scratch, 'backup'),
  });
  assert.equal(JSON.parse(await readFile(join(appDir, 'package.json'), 'utf8')).version, '0.2.0');
  await writeFile(join(appDir, 'cli', 'a.mjs.rf-tmp-999-1-1'), 'residue\n');
  assert.equal(await recoverSwap(appDir), true);
  assert.deepEqual(await snapshotTree(appDir), before);
});
