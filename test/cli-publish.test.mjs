import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, renameSync as fsRenameSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publishModule = pathToFileURL(path.join(rootDir, 'cli', 'lib', 'publish.mjs')).href;
const layoutModule = pathToFileURL(path.join(rootDir, 'cli', 'lib', 'layout.mjs')).href;

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'render-fit-publish-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('index upsert keeps other entries and their order', async () => {
  const { upsertEntry } = await import(publishModule);
  const entries = [
    { name: 'casa', title: 'Casa', extra: 1 },
    { name: 'taller', title: 'Taller' },
    { name: 'jardin', title: 'Jardín' },
  ];
  const updated = upsertEntry(entries, { name: 'taller', title: 'Taller nuevo' });
  assert.deepEqual(updated, [
    { name: 'casa', title: 'Casa', extra: 1 },
    { name: 'taller', title: 'Taller nuevo' },
    { name: 'jardin', title: 'Jardín' },
  ]);
  assert.equal(entries[1].title, 'Taller');
  const appended = upsertEntry(entries, { name: 'nuevo', title: 'Nuevo' });
  assert.deepEqual(appended.map((entry) => entry.name), ['casa', 'taller', 'jardin', 'nuevo']);
});

test('publish replaces the space and upserts the repo index in order', async (t) => {
  const { makeLayout } = await import(layoutModule);
  const { publish } = await import(publishModule);
  const repo = tempDir(t);
  const layout = makeLayout({ root: repo, name: 'house' });
  mkdirSync(layout.spacesDir, { recursive: true });
  mkdirSync(layout.publicDir, { recursive: true });
  writeFileSync(path.join(layout.publicDir, 'old.txt'), 'old');
  writeFileSync(layout.index, JSON.stringify([
    { name: 'first', title: 'First' },
    { name: 'house', title: 'Old house' },
    { name: 'last', title: 'Last' },
  ], null, 1) + '\n');
  mkdirSync(layout.out, { recursive: true });
  writeFileSync(path.join(layout.out, 'space.json'), JSON.stringify({ title: 'New house' }));
  writeFileSync(path.join(layout.out, 'scene.glb'), 'new');

  publish(layout, 'house');

  const entries = JSON.parse(readFileSync(layout.index, 'utf8'));
  assert.deepEqual(entries, [
    { name: 'first', title: 'First' },
    { name: 'house', title: 'New house' },
    { name: 'last', title: 'Last' },
  ]);
  assert.equal(existsSync(path.join(layout.publicDir, 'old.txt')), false);
  assert.equal(readFileSync(path.join(layout.publicDir, 'scene.glb'), 'utf8'), 'new');
  assert.equal(existsSync(layout.previous), false);
  assert.equal(existsSync(layout.out), false);
  assert.equal(existsSync(layout.workIndex), false);
  assert.deepEqual(readdirSync(path.dirname(layout.indexLock)).filter((n) => n.includes('.acquire-')), []);
});

test('publish appends a new space and keeps existing entries', async (t) => {
  const { makeLayout } = await import(layoutModule);
  const { publish } = await import(publishModule);
  const repo = tempDir(t);
  const layout = makeLayout({ root: repo, name: 'new' });
  mkdirSync(layout.spacesDir, { recursive: true });
  writeFileSync(layout.index, JSON.stringify([{ name: 'a', title: 'A' }, { name: 'b', title: 'B' }], null, 1) + '\n');
  mkdirSync(layout.out, { recursive: true });
  writeFileSync(path.join(layout.out, 'space.json'), JSON.stringify({ title: 'New' }));
  publish(layout, 'new');
  assert.deepEqual(JSON.parse(readFileSync(layout.index, 'utf8')), [
    { name: 'a', title: 'A' },
    { name: 'b', title: 'B' },
    { name: 'new', title: 'New' },
  ]);
});

test('a failed index swap restores the previous space and keeps the old index', async (t) => {
  const { makeLayout } = await import(layoutModule);
  const { publish } = await import(publishModule);
  const repo = tempDir(t);
  const layout = makeLayout({ root: repo, name: 'house' });
  mkdirSync(layout.spacesDir, { recursive: true });
  mkdirSync(layout.publicDir, { recursive: true });
  writeFileSync(path.join(layout.publicDir, 'old.txt'), 'old');
  const oldIndex = JSON.stringify([{ name: 'house', title: 'Old' }, { name: 'other', title: 'Other' }], null, 1) + '\n';
  writeFileSync(layout.index, oldIndex);
  mkdirSync(layout.out, { recursive: true });
  writeFileSync(path.join(layout.out, 'space.json'), JSON.stringify({ title: 'New' }));
  writeFileSync(path.join(layout.out, 'new.txt'), 'new');

  assert.throws(() => publish(layout, 'house', {
    renameSync(from, to) {
      if (path.resolve(from) === path.resolve(layout.workIndex) && path.resolve(to) === path.resolve(layout.index)) {
        throw new Error('simulated index failure');
      }
      return fsRenameSync(from, to);
    },
  }), /simulated index failure/);

  assert.equal(readFileSync(path.join(layout.publicDir, 'old.txt'), 'utf8'), 'old');
  assert.equal(existsSync(path.join(layout.publicDir, 'new.txt')), false);
  assert.equal(readFileSync(layout.index, 'utf8'), oldIndex);
  assert.equal(existsSync(layout.previous), false);
  assert.deepEqual(readdirSync(path.dirname(layout.indexLock)).filter((n) => n.includes('.acquire-')), []);
});

test('a failed space swap restores the previous space', async (t) => {
  const { makeLayout } = await import(layoutModule);
  const { publish } = await import(publishModule);
  const repo = tempDir(t);
  const layout = makeLayout({ root: repo, name: 'house' });
  mkdirSync(layout.spacesDir, { recursive: true });
  mkdirSync(layout.publicDir, { recursive: true });
  writeFileSync(path.join(layout.publicDir, 'old.txt'), 'old');
  writeFileSync(layout.index, '[]\n');
  mkdirSync(layout.out, { recursive: true });
  writeFileSync(path.join(layout.out, 'space.json'), JSON.stringify({ title: 'New' }));

  assert.throws(() => publish(layout, 'house', {
    renameSync(from, to) {
      if (path.resolve(from) === path.resolve(layout.out)) throw new Error('simulated move failure');
      return fsRenameSync(from, to);
    },
  }), /simulated move failure/);

  assert.equal(readFileSync(path.join(layout.publicDir, 'old.txt'), 'utf8'), 'old');
  assert.equal(readFileSync(layout.index, 'utf8'), '[]\n');
  assert.equal(existsSync(layout.previous), false);
});

test('recoverPrevious puts back a space interrupted halfway through publishing', async (t) => {
  const { makeLayout } = await import(layoutModule);
  const { recoverPrevious } = await import(publishModule);
  const repo = tempDir(t);
  const layout = makeLayout({ root: repo, name: 'house' });
  mkdirSync(layout.previous, { recursive: true });
  writeFileSync(path.join(layout.previous, 'old.txt'), 'old');
  recoverPrevious(layout);
  assert.equal(readFileSync(path.join(layout.publicDir, 'old.txt'), 'utf8'), 'old');
  assert.equal(existsSync(layout.previous), false);
});

test('out layout publishes beside the config and never touches the repo index', async (t) => {
  const { makeLayout } = await import(layoutModule);
  const { publish } = await import(publishModule);
  const repo = tempDir(t);
  const repoIndexDir = path.join(repo, 'web', 'public', 'spaces');
  mkdirSync(repoIndexDir, { recursive: true });
  const repoIndex = path.join(repoIndexDir, 'index.json');
  writeFileSync(repoIndex, '[{"name":"keep","title":"Keep"}]\n');
  const out = path.join(repo, 'chosen');
  const layout = makeLayout({ root: repo, name: 'house', out });
  mkdirSync(layout.out, { recursive: true });
  writeFileSync(path.join(layout.out, 'space.json'), JSON.stringify({ title: 'House' }));
  writeFileSync(path.join(layout.out, 'scene.glb'), 'scene');

  publish(layout, 'house');

  assert.equal(readFileSync(path.join(out, 'house', 'scene.glb'), 'utf8'), 'scene');
  assert.equal(readFileSync(repoIndex, 'utf8'), '[{"name":"keep","title":"Keep"}]\n');
  assert.equal(existsSync(path.join(out, 'index.json')), false);
  assert.equal(existsSync(path.join(layout.previous)), false);
});

