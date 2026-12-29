import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const layoutModule = pathToFileURL(path.join(rootDir, 'cli', 'lib', 'layout.mjs')).href;

test('repo layout keeps work under work/<name> and publishes to web/public/spaces', async () => {
  const { makeLayout } = await import(layoutModule);
  const layout = makeLayout({ root: '/repo', name: 'house' });
  assert.equal(layout.work, path.join('/repo', 'work', 'house'));
  assert.equal(layout.out, path.join('/repo', 'work', 'house', 'out'));
  assert.equal(layout.publicDir, path.join('/repo', 'web', 'public', 'spaces', 'house'));
  assert.equal(layout.spacesDir, path.join('/repo', 'web', 'public', 'spaces'));
  assert.equal(layout.index, path.join('/repo', 'web', 'public', 'spaces', 'index.json'));
  assert.equal(layout.workIndex, path.join('/repo', 'work', 'house', 'index.json'));
  assert.equal(layout.buildLock, path.join('/repo', 'work', 'house', 'build.lock'));
  assert.equal(layout.indexLock, path.join('/repo', 'work', 'index.lock'));
  assert.equal(layout.previous, path.join('/repo', 'work', 'house', 'previous'));
  assert.equal(layout.log, path.join('/repo', 'work', 'house', 'blender.log'));
});

test('out layout keeps work under <out>/.work/<name> and publishes to <out>/<name>', async () => {
  const { makeLayout } = await import(layoutModule);
  const layout = makeLayout({ root: '/repo', name: 'house', out: '/chosen' });
  assert.equal(layout.work, path.join('/chosen', '.work', 'house'));
  assert.equal(layout.out, path.join('/chosen', '.work', 'house', 'out'));
  assert.equal(layout.publicDir, path.join('/chosen', 'house'));
  assert.equal(layout.spacesDir, '/chosen');
  assert.equal(layout.index, null);
  assert.equal(layout.indexLock, null);
  assert.equal(layout.buildLock, path.join('/chosen', '.work', 'house', 'build.lock'));
  assert.equal(layout.previous, path.join('/chosen', '.work', 'house', 'previous'));
  assert.equal(layout.log, path.join('/chosen', '.work', 'house', 'blender.log'));
});

test('draft layout matches the default and --out destinations', async () => {
  const { draftLayout } = await import(layoutModule);
  const repoDraft = draftLayout({ root: '/repo', name: 'house' });
  assert.equal(repoDraft.config, path.join('/repo', 'spaces', 'house.json'));
  assert.equal(repoDraft.work, path.join('/repo', 'work', 'house'));
  const outDraft = draftLayout({ root: '/repo', name: 'house', out: '/chosen' });
  assert.equal(outDraft.config, path.join('/chosen', 'house.json'));
  assert.equal(outDraft.work, path.join('/chosen', '.work', 'house'));
});
