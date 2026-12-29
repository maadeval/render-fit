import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin', 'render-fit.mjs');

function cli(args, options = {}) {
  return spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: 'utf8', ...options });
}

test('--help lists every command', () => {
  for (const args of [['--help'], ['-h'], ['help']]) {
    const result = cli(args);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /render-fit <command>/);
    for (const command of ['doctor', 'draft', 'build', 'preview', 'version', 'update']) {
      assert.match(result.stdout, new RegExp(`\\b${command}\\b`));
    }
  }
});

test('unknown command exits 1 with a message', () => {
  const result = cli(['frobnicate']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unknown command.*frobnicate/i);
});

test('missing command exits 1 and prints help', () => {
  const result = cli([]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /usage|command/i);
});

test('command modules not built yet report not available yet', () => {
  for (const command of ['doctor', 'version', 'update']) {
    if (existsSync(path.join(root, 'cli', 'commands', `${command}.mjs`))) continue;
    const result = cli([command]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`${command} is not available yet`));
  }
});

test('each implemented command supports --help', () => {
  for (const command of ['draft', 'build', 'preview']) {
    const result = cli([command, '--help']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`render-fit ${command}`));
  }
});

test('an interrupted update is undone before any command runs', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'render-fit-main-'));
  try {
    mkdirSync(path.join(dir, 'cli'), { recursive: true });
    mkdirSync(path.join(dir, 'backup', 'cli'), { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), '{"version":"0.2.0"}\n');
    writeFileSync(path.join(dir, 'cli', 'a.mjs'), 'mixed new\n');
    writeFileSync(path.join(dir, 'cli', 'new.mjs'), 'added by the swap\n');
    writeFileSync(path.join(dir, 'backup', 'cli', 'a.mjs'), 'old a\n');
    writeFileSync(
      path.join(dir, '.render-fit-update.json'),
      JSON.stringify({ backupDir: path.join(dir, 'backup'), workDir: null, backedUp: ['cli/a.mjs'], createdFiles: ['cli/new.mjs'] }),
    );
    const result = cli(['--help'], { env: { ...process.env, RENDER_FIT_HOME: dir } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(path.join(dir, 'cli', 'a.mjs'), 'utf8'), 'old a\n');
    assert.equal(existsSync(path.join(dir, 'cli', 'new.mjs')), false);
    assert.equal(existsSync(path.join(dir, '.render-fit-update.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('build without a config exits non-zero with usage', () => {
  const result = cli(['build']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /usage|config/i);
});

test('draft and build --help document --out', () => {
  for (const command of ['draft', 'build', 'preview']) {
    const result = cli([command, '--help']);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /--out/);
  }
});

test('package bin and scripts delegate to the CLI', async () => {
  const { readFileSync } = await import('node:fs');
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.bin?.['render-fit'], 'bin/render-fit.mjs');
  assert.equal(pkg.scripts.draft, 'node bin/render-fit.mjs draft');
  assert.equal(pkg.scripts.space, 'node bin/render-fit.mjs build');
  assert.equal(pkg.scripts.test, 'node --test test/');
  assert.equal(pkg.scripts.dev, 'vite web');
  assert.equal(pkg.scripts.build, 'vite build web');
  assert.equal(pkg.scripts.preview, 'vite preview web');
});

test('the doctor child of a running update keeps the pending journal', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'render-fit-main-'));
  try {
    mkdirSync(path.join(dir, 'cli'), { recursive: true });
    mkdirSync(path.join(dir, 'backup', 'cli'), { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), '{"version":"0.2.0"}\n');
    writeFileSync(path.join(dir, 'cli', 'a.mjs'), 'mixed new\n');
    writeFileSync(path.join(dir, 'backup', 'cli', 'a.mjs'), 'old a\n');
    writeFileSync(
      path.join(dir, '.render-fit-update.json'),
      JSON.stringify({ backupDir: path.join(dir, 'backup'), workDir: null, backedUp: ['cli/a.mjs'], createdFiles: [] }),
    );
    const result = cli(['--help'], {
      env: { ...process.env, RENDER_FIT_HOME: dir, RENDER_FIT_UPDATE_CHILD: '1' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(path.join(dir, 'cli', 'a.mjs'), 'utf8'), 'mixed new\n');
    assert.equal(existsSync(path.join(dir, '.render-fit-update.json')), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
