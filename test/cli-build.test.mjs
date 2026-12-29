import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildModule = pathToFileURL(path.join(rootDir, 'cli', 'commands', 'build.mjs')).href;

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'render-fit-build-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const FAKE_PYTHON = `#!/bin/sh
exec node "$FAKE_ROOT/fake-python.mjs" "$@"
`;

const FAKE_BLENDER = `#!/bin/sh
exec node "$FAKE_ROOT/fake-blender.mjs" "$@"
`;

const FAKE_PYTHON_JS = `import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const script = args[1];
const rest = args.slice(2);
if (script === '-c' && rest[0] && rest[0].includes('msvcrt')) {
  const result = spawnSync('python3', ['-I', '-c', ...rest], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}
const root = process.env.FAKE_ROOT;
const name = script === '-c' ? 'warning' : path.basename(script);
appendFileSync(path.join(root, 'steps.log'), name + '\\n');
if (script === '-c') {
  if (process.env.FAKE_WARN === '1') {
    process.stdout.write('warning: 1234567 triangles placed, over the budget of 900000 even after simplifying: the page may be slow\\n');
  }
  process.exit(0);
}
if (name === 'encode_lightmap.py') {
  copyFileSync(path.join(rest[0], 'space.json'), path.join(rest[1], 'space.json'));
}
`;

const FAKE_BLENDER_JS = `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const after = process.argv.slice(process.argv.indexOf('--') + 1);
const [config, work, out, ...flags] = after;
appendFileSync(path.join(process.env.FAKE_ROOT, 'steps.log'), 'blender' + (flags.length ? ' ' + flags.join(' ') : '') + '\\n');
if (process.env.FAKE_FAIL_BLENDER === '1') {
  for (let i = 1; i <= 25; i++) console.log('fake line ' + i);
  console.error('blender error');
  process.exit(1);
}
console.log('[mesh] fake');
console.log('[bake] fake');
console.log('plain line');
const configInfo = JSON.parse(readFileSync(config, 'utf8'));
writeFileSync(path.join(work, 'space.json'), JSON.stringify({ title: configInfo.title || 'Space' }));
writeFileSync(path.join(out, 'scene.glb'), 'scene');
`;

const FAKE_PACK = `import { appendFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
appendFileSync(path.join(process.env.FAKE_ROOT, 'steps.log'), 'pack_web.mjs\\n');
writeFileSync(path.join(process.argv[2], 'collision.glb'), 'collision');
`;

function fakeRoot(t) {
  const root = tempDir(t);
  mkdirSync(path.join(root, '.venv', 'bin'), { recursive: true });
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  mkdirSync(path.join(root, 'blender'), { recursive: true });
  mkdirSync(path.join(root, 'input'), { recursive: true });
  writeFileSync(path.join(root, 'input', 'house.skp'), 'fake model');
  const python = path.join(root, '.venv', 'bin', 'python');
  const blender = path.join(root, 'blender', 'Blender');
  writeFileSync(python, FAKE_PYTHON);
  writeFileSync(blender, FAKE_BLENDER);
  chmodSync(python, 0o755);
  chmodSync(blender, 0o755);
  writeFileSync(path.join(root, 'fake-python.mjs'), FAKE_PYTHON_JS);
  writeFileSync(path.join(root, 'fake-blender.mjs'), FAKE_BLENDER_JS);
  writeFileSync(path.join(root, 'scripts', 'pack_web.mjs'), FAKE_PACK);
  return { root, blender };
}

function runBuild(root, blender, args, cwd, extraEnv = {}) {
  const code = `import { run } from ${JSON.stringify(buildModule)};
const code = await run(JSON.parse(process.env.BUILD_ARGS), {
  root: process.env.FAKE_ROOT,
  cwd: process.env.FAKE_CWD,
  env: process.env,
});
process.exitCode = code;`;
  return spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      BLENDER: blender,
      RENDER_FIT_PYTHON: 'python3',
      FAKE_ROOT: root,
      FAKE_CWD: cwd,
      FAKE_WARN: '1',
      BUILD_ARGS: JSON.stringify(args),
      ...extraEnv,
    },
  });
}

function steps(root) {
  return readFileSync(path.join(root, 'steps.log'), 'utf8').trim().split(/\r?\n/);
}

test('build --out runs every step in order, publishes beside the config and warns last', { skip: process.platform === 'win32' }, (t) => {
  const { root, blender } = fakeRoot(t);
  const workDir = tempDir(t);
  const config = path.join(workDir, 'house.json');
  writeFileSync(config, JSON.stringify({ title: 'House', source: 'input/house.skp' }));
  const out = path.join(workDir, 'chosen');

  const result = runBuild(root, blender, [config, '--preview', '--out', out], workDir);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(steps(root), [
    'skp_export.py',
    'check_space.py',
    'texture_maps.py',
    'blender --preview',
    'encode_lightmap.py',
    'pack_web.mjs',
    'warning',
  ]);
  assert.equal(JSON.parse(readFileSync(path.join(out, 'house', 'space.json'), 'utf8')).title, 'House');
  assert.equal(readFileSync(path.join(out, 'house', 'scene.glb'), 'utf8'), 'scene');
  assert.equal(readFileSync(path.join(out, 'house', 'collision.glb'), 'utf8'), 'collision');
  assert.equal(existsSync(path.join(out, '.work', 'house', 'blender.log')), true);
  assert.equal(existsSync(path.join(out, 'index.json')), false);
  assert.equal(existsSync(path.join(root, 'web', 'public', 'spaces', 'index.json')), false);

  assert.match(result.stdout, /\[mesh\] fake/);
  assert.match(result.stdout, /\[bake\] fake/);
  assert.doesNotMatch(result.stdout, /plain line/);
  const lines = result.stdout.trim().split(/\r?\n/);
  assert.match(lines.at(-1), /^warning: 1234567 triangles placed/);
  assert.match(lines.at(-2), /total/);
});

test('build in the repo layout publishes and upserts the index', { skip: process.platform === 'win32' }, (t) => {
  const { root, blender } = fakeRoot(t);
  const config = path.join(root, 'spaces', 'house.json');
  mkdirSync(path.dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify({ title: 'Repo house', source: 'input/house.skp' }));
  const spaces = path.join(root, 'web', 'public', 'spaces');
  mkdirSync(spaces, { recursive: true });
  const oldIndex = `${JSON.stringify([{ name: 'other', title: 'Other' }, { name: 'house', title: 'Old' }], null, 1)}\n`;
  writeFileSync(path.join(spaces, 'index.json'), oldIndex);

  const result = runBuild(root, blender, [config], root);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(JSON.parse(readFileSync(path.join(spaces, 'index.json'), 'utf8')), [
    { name: 'other', title: 'Other' },
    { name: 'house', title: 'Repo house' },
  ]);
  assert.equal(JSON.parse(readFileSync(path.join(spaces, 'house', 'space.json'), 'utf8')).title, 'Repo house');
  assert.deepEqual(readdirSync(path.join(root, 'work')).filter((name) => name.includes('.acquire-')), []);
  assert.deepEqual(readdirSync(path.join(root, 'work', 'house')).filter((name) => name.includes('.acquire-')), []);
  assert.equal(steps(root).includes('blender'), true);
});

test('a failed Blender run prints the last 20 lines and keeps the published space', { skip: process.platform === 'win32' }, (t) => {
  const { root, blender } = fakeRoot(t);
  const workDir = tempDir(t);
  const config = path.join(workDir, 'house.json');
  writeFileSync(config, JSON.stringify({ title: 'House', source: 'input/house.skp' }));
  const out = path.join(workDir, 'chosen');
  mkdirSync(path.join(out, 'house'), { recursive: true });
  writeFileSync(path.join(out, 'house', 'old.txt'), 'old');

  const result = runBuild(root, blender, [config, '--out', out], workDir, { FAKE_FAIL_BLENDER: '1' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /fake line 25/);
  assert.doesNotMatch(result.stdout, /fake line 5\b/);
  assert.match(result.stderr, /Blender failed, full log in .*blender\.log/);
  assert.equal(readFileSync(path.join(out, 'house', 'old.txt'), 'utf8'), 'old');
  assert.equal(existsSync(path.join(out, 'house', 'scene.glb')), false);
  assert.equal(existsSync(path.join(out, '.work', 'house', 'blender.log')), true);
});

test('empty --out is rejected and preview refuses --out for a directory', async (t) => {
  const { parseBuildArgs } = await import('../cli/commands/build.mjs');
  const { parseDraftArgs } = await import('../cli/commands/draft.mjs');
  const preview = await import('../cli/commands/preview.mjs');
  assert.throws(() => parseDraftArgs(['model.skp', '--out', '']), /--out needs a directory/);
  assert.throws(() => parseDraftArgs(['model.skp', '--out=']), /--out needs a directory/);
  assert.throws(() => parseBuildArgs(['c.json', '--out', '']), /--out needs a directory/);
  assert.throws(() => parseBuildArgs(['c.json', '--out=']), /--out needs a directory/);
  assert.throws(() => preview.parsePreviewArgs(['c.json', '--out=']), /--out needs a directory/);
  const dir = tempDir(t);
  const originalError = process.stderr.write;
  let stderr = '';
  process.stderr.write = (chunk) => {
    stderr += chunk;
    return true;
  };
  try {
    assert.equal(await preview.run([dir, '--out', dir]), 1);
  } finally {
    process.stderr.write = originalError;
  }
  assert.match(stderr, /--out only applies to a \.json config/);
});
