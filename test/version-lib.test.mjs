import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  checkVersion,
  compareSemver,
  readInstalledVersion,
  resolveAppDir,
} from '../cli/lib/version.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_COMMAND = pathToFileURL(join(REPO_ROOT, 'cli', 'commands', 'version.mjs')).href;

async function scratchDir(t, prefix = 'render-fit-version-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeFileDeep(filePath, content) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
}

async function writeManifest(dir, manifest, name = 'latest.json') {
  const filePath = join(dir, name);
  await writeFile(filePath, JSON.stringify(manifest, null, 2));
  return pathToFileURL(filePath).href;
}

function baseEnv(extra = {}) {
  const env = { ...process.env };
  delete env.RENDER_FIT_HOME;
  delete env.RENDER_FIT_MANIFEST_URL;
  delete env.RENDER_FIT_NO_INSTALL;
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function runVersionCommand(args, env) {
  const source = `const { run } = await import(${JSON.stringify(VERSION_COMMAND)}); process.exitCode = await run(${JSON.stringify(args)});`;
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

test('compareSemver orders versions and prereleases', () => {
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.0', '1.0.1'), -1);
  assert.equal(compareSemver('1.0.1', '1.0.0'), 1);
  assert.equal(compareSemver('1.10.0', '1.9.9'), 1);
  assert.equal(compareSemver('2.0.0', '1.99.99'), 1);
  assert.equal(compareSemver('v1.2.3', '1.2.3'), 0);
  assert.equal(compareSemver('1.0.0-beta', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0', '1.0.0-beta'), 1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-beta'), -1);
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.equal(compareSemver('1.0.0-beta.1', '1.0.0-beta.1'), 0);
  assert.equal(compareSemver('1.0.0-1', '1.0.0-alpha'), -1);
  assert.equal(compareSemver('1.0.0+build.1', '1.0.0'), 0);
  assert.throws(() => compareSemver('not-a-version', '1.0.0'), /invalid semver/);
});

test('readInstalledVersion reads package.json and resolveAppDir honours RENDER_FIT_HOME', async (t) => {
  const appDir = await scratchDir(t);
  await writeFile(join(appDir, 'package.json'), JSON.stringify({ name: 'render-fit', version: '0.4.2' }));
  assert.equal(await readInstalledVersion(appDir), '0.4.2');
  const previous = process.env.RENDER_FIT_HOME;
  try {
    process.env.RENDER_FIT_HOME = appDir;
    assert.equal(resolveAppDir(), appDir);
    assert.equal(await readInstalledVersion(), '0.4.2');
  } finally {
    if (previous === undefined) delete process.env.RENDER_FIT_HOME;
    else process.env.RENDER_FIT_HOME = previous;
  }
  assert.equal(resolveAppDir(appDir), appDir);
});

test('checkVersion against a file:// manifest reports newer and same versions', async (t) => {
  const appDir = await scratchDir(t);
  await writeFile(join(appDir, 'package.json'), JSON.stringify({ version: '0.1.0' }));
  const newerUrl = await writeManifest(appDir, {
    version: '0.2.0',
    tarball: 'file:///tmp/unused.tar.gz',
    sha256: 'a'.repeat(64),
    notes: 'newer',
  }, 'newer.json');
  const sameUrl = await writeManifest(appDir, {
    version: '0.1.0',
    tarball: 'file:///tmp/unused.tar.gz',
    sha256: 'a'.repeat(64),
    notes: 'same',
  }, 'same.json');

  const newer = await checkVersion({ appDir, manifestUrl: newerUrl });
  assert.deepEqual(newer, { installed: '0.1.0', latest: '0.2.0', updateAvailable: true });

  const same = await checkVersion({ appDir, manifestUrl: sameUrl });
  assert.deepEqual(same, { installed: '0.1.0', latest: '0.1.0', updateAvailable: false });
});

test('checkVersion returns unknown without throwing on unreachable, invalid and slow manifests', async (t) => {
  const appDir = await scratchDir(t);
  await writeFile(join(appDir, 'package.json'), JSON.stringify({ version: '0.1.0' }));

  const missing = await checkVersion({ appDir, manifestUrl: pathToFileURL(join(appDir, 'missing.json')).href });
  assert.equal(missing.unknown, true);
  assert.match(missing.reason, /cannot read/);

  const badJsonPath = join(appDir, 'bad.json');
  await writeFile(badJsonPath, '{not json');
  const badJson = await checkVersion({ appDir, manifestUrl: pathToFileURL(badJsonPath).href });
  assert.equal(badJson.unknown, true);
  assert.match(badJson.reason, /invalid JSON/);

  const badUrl = await checkVersion({ appDir, manifestUrl: 'not a url' });
  assert.equal(badUrl.unknown, true);
  assert.match(badUrl.reason, /invalid URL/);

  const unsupported = await checkVersion({ appDir, manifestUrl: 'ftp://example.com/latest.json' });
  assert.equal(unsupported.unknown, true);
  assert.match(unsupported.reason, /unsupported URL protocol/);

  const slowFetch = (_url, { signal }) => new Promise((_resolvePromise, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const timedOut = await checkVersion({
    appDir,
    manifestUrl: 'https://example.invalid/latest.json',
    timeoutMs: 25,
    fetchImpl: slowFetch,
  });
  assert.equal(timedOut.unknown, true);
  assert.match(timedOut.reason, /timed out after 25 ms/);
});

test('version command prints installed version and exits 0', async (t) => {
  const appDir = await scratchDir(t);
  await writeFile(join(appDir, 'package.json'), JSON.stringify({ version: '0.3.1' }));

  const human = await runVersionCommand([], baseEnv({ RENDER_FIT_HOME: appDir }));
  assert.equal(human.exitCode, 0, human.stderr);
  assert.equal(human.stderr, '');
  assert.equal(human.stdout.trim(), '[render-fit] version 0.3.1');

  const json = await runVersionCommand(['--json'], baseEnv({ RENDER_FIT_HOME: appDir }));
  assert.equal(json.exitCode, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout.trim()), { installed: '0.3.1' });
});

test('version --check prints known and unknown JSON and always exits 0', async (t) => {
  const appDir = await scratchDir(t);
  await writeFile(join(appDir, 'package.json'), JSON.stringify({ version: '0.1.0' }));
  const newerUrl = await writeManifest(appDir, {
    version: '0.5.0',
    tarball: 'file:///tmp/unused.tar.gz',
    sha256: 'b'.repeat(64),
  }, 'newer.json');
  const newer = await runVersionCommand(
    ['--check'],
    baseEnv({ RENDER_FIT_HOME: appDir, RENDER_FIT_MANIFEST_URL: newerUrl }),
  );
  assert.equal(newer.exitCode, 0, newer.stderr);
  assert.deepEqual(JSON.parse(newer.stdout.trim()), {
    installed: '0.1.0',
    latest: '0.5.0',
    update_available: true,
  });

  const sameUrl = await writeManifest(appDir, {
    version: '0.1.0',
    tarball: 'file:///tmp/unused.tar.gz',
    sha256: 'c'.repeat(64),
  }, 'same.json');
  const same = await runVersionCommand(
    ['--check', '--json'],
    baseEnv({ RENDER_FIT_HOME: appDir, RENDER_FIT_MANIFEST_URL: sameUrl }),
  );
  assert.equal(same.exitCode, 0, same.stderr);
  assert.deepEqual(JSON.parse(same.stdout.trim()), {
    installed: '0.1.0',
    latest: '0.1.0',
    update_available: false,
  });

  const unknown = await runVersionCommand(
    ['--check'],
    baseEnv({
      RENDER_FIT_HOME: appDir,
      RENDER_FIT_MANIFEST_URL: pathToFileURL(join(appDir, 'missing.json')).href,
    }),
  );
  assert.equal(unknown.exitCode, 0, unknown.stderr);
  const parsedUnknown = JSON.parse(unknown.stdout.trim());
  assert.equal(parsedUnknown.unknown, true);
  assert.equal(typeof parsedUnknown.reason, 'string');
  assert.ok(parsedUnknown.reason.length > 0);
  assert.equal('installed' in parsedUnknown, false);
});

test('version refuses to report while an interrupted update cannot be undone', async (t) => {
  const appDir = await scratchDir(t);
  await writeFileDeep(join(appDir, 'package.json'), JSON.stringify({ version: '0.1.0' }) + '\n');
  await writeFileDeep(join(appDir, '.render-fit-update.json'), '{not json');
  const result = await runVersionCommand([], baseEnv({ RENDER_FIT_HOME: appDir }));
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /could not undo an interrupted update/);
  assert.equal(result.stdout, '');
});
