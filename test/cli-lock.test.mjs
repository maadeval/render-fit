import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lockModule = path.join(root, 'cli', 'lib', 'lock.mjs');
const bin = path.join(root, 'bin', 'render-fit.mjs');

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'render-fit-lock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a lock is exclusive and released explicitly', async (t) => {
  const { acquireLock, LockedError } = await import(pathToFileURL(lockModule).href);
  const file = path.join(tempDir(t), 'work', 'build.lock');
  const held = acquireLock(file);
  assert.equal(existsSync(file), true);
  assert.throws(() => acquireLock(file), (error) => error instanceof LockedError || error.code === 'ELOCKED');
  held.release();
  assert.equal(existsSync(file), false);
  const again = acquireLock(file);
  again.release();
});

test('a lock left by a dead process is recovered', async (t) => {
  const { acquireLock } = await import(pathToFileURL(lockModule).href);
  const dir = tempDir(t);
  const file = path.join(dir, 'build.lock');
  const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  writeFileSync(file, JSON.stringify({ pid: dead.pid, host: os.hostname(), token: 'stale', time: 0 }));
  const lock = acquireLock(file);
  const content = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(content.pid, process.pid);
  assert.notEqual(content.token, 'stale');
  lock.release();
});

test('a blocking lock waits for the holder to release it', async (t) => {
  const { acquireLock } = await import(pathToFileURL(lockModule).href);
  const file = path.join(tempDir(t), 'index.lock');
  const code = `import { acquireLock } from ${JSON.stringify(pathToFileURL(lockModule).href)};
    const lock = acquireLock(${JSON.stringify(file)});
    process.stdout.write('locked\\n');
    setTimeout(() => { lock.release(); process.exit(0); }, 250);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  const started = Date.now();
  const lock = acquireLock(file, { blocking: true, poll: 20 });
  const waited = Date.now() - started;
  lock.release();
  await new Promise((resolve) => child.once('exit', resolve));
  assert.ok(waited >= 150, `waited only ${waited} ms`);
});

test('build refuses a space that is already being built in the out layout', (t) => {
  const dir = tempDir(t);
  const config = path.join(dir, 'house.json');
  writeFileSync(config, JSON.stringify({ source: 'input/house.skp' }));
  const work = path.join(dir, '.work', 'house');
  mkdirSync(work, { recursive: true });
  writeFileSync(path.join(work, 'build.lock'), JSON.stringify({
    pid: process.pid, host: os.hostname(), token: 'active', time: Date.now(),
  }));
  const result = spawnSync(process.execPath, [bin, 'build', config, '--out', dir], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /house is already being built/);
  assert.equal(existsSync(path.join(dir, 'house')), false);
});
