import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin', 'render-fit.mjs');
const python = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'render-fit-draft-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('draft --out never overwrites an existing config without --force', (t) => {
  if (!existsSync(python)) return t.skip('repo .venv python is not installed');
  const dir = tempDir(t);
  const source = path.join(dir, 'model.skp');
  const config = path.join(dir, 'model.json');
  writeFileSync(source, 'not a real sketchup file, but it exists');
  writeFileSync(config, '{"keep":true}\n');
  const result = spawnSync(process.execPath, [bin, 'draft', source, '--out', dir], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /already exists/);
  assert.match(result.stderr, /--force/);
  assert.equal(readFileSync(config, 'utf8'), '{"keep":true}\n');
  assert.equal(existsSync(path.join(dir, '.work')), false);
});

test('draft destinations place config in spaces/ or <out>/ and work in work/ or <out>/.work/', (t) => {
  if (!existsSync(python)) return t.skip('repo .venv python is not installed');
  const dir = tempDir(t);
  const code = `
import sys
sys.path.insert(0, sys.argv[1])
import draft_space
from pathlib import Path
out = Path(sys.argv[2])
print(draft_space.config_path('house', str(out)))
print(draft_space.work_path('house', str(out)))
print(draft_space.config_path('house'))
print(draft_space.work_path('house'))
`;
  const result = spawnSync(python, ['-I', '-c', code, path.join(root, 'scripts'), dir], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split(/\r?\n/);
  const resolved = realpathSync(dir);
  assert.equal(lines[0], path.join(resolved, 'house.json'));
  assert.equal(lines[1], path.join(resolved, '.work', 'house'));
  assert.equal(lines[2], path.join(root, 'spaces', 'house.json'));
  assert.equal(lines[3], path.join(root, 'work', 'house'));
});
