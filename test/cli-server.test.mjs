import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverModule = pathToFileURL(path.join(rootDir, 'cli', 'lib', 'server.mjs')).href;

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'render-fit-server-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('findSpaces finds each subfolder with space.json, or the folder itself', async (t) => {
  const { findSpaces } = await import(serverModule);
  const parent = tempDir(t);
  mkdirSync(path.join(parent, 'house'));
  writeFileSync(path.join(parent, 'house', 'space.json'), '{"title":"Casa"}');
  mkdirSync(path.join(parent, 'empty'));
  mkdirSync(path.join(parent, '.work'));
  writeFileSync(path.join(parent, '.work', 'space.json'), '{}');

  assert.deepEqual(findSpaces(parent).map((space) => space.name), ['house']);

  mkdirSync(path.join(parent, 'single'));
  writeFileSync(path.join(parent, 'single', 'space.json'), '{"title":"Sola"}');
  const single = findSpaces(path.join(parent, 'single'));
  assert.equal(single.length, 1);
  assert.equal(single[0].name, 'single');
  assert.equal(single[0].dir, path.join(parent, 'single'));
});

test('server serves dist assets, synthesized index and streamed space files', async (t) => {
  const { startServer } = await import(serverModule);
  const dir = tempDir(t);
  const dist = path.join(dir, 'dist');
  mkdirSync(path.join(dist, 'assets'), { recursive: true });
  mkdirSync(path.join(dist, 'character'), { recursive: true });
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>fake viewer</title>');
  writeFileSync(path.join(dist, 'assets', 'app.js'), 'console.log("ok");');
  writeFileSync(path.join(dist, 'character', 'walker.glb'), Buffer.from([1, 2, 3]));
  const space = path.join(dir, 'house');
  mkdirSync(space, { recursive: true });
  writeFileSync(path.join(space, 'space.json'), JSON.stringify({ title: 'Casa' }));
  writeFileSync(path.join(space, 'scene.glb'), Buffer.from([4, 5, 6, 7]));

  const server = await startServer({ distDir: dist, spaces: [{ name: 'house', dir: space }], port: 0 });
  t.after(() => server.close());
  const base = server.url;

  let response = await fetch(`${base}/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/html/);
  assert.match(await response.text(), /fake viewer/);

  response = await fetch(`${base}/assets/app.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /javascript/);
  assert.equal(await response.text(), 'console.log("ok");');

  response = await fetch(`${base}/spaces/index.json`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  assert.deepEqual(await response.json(), [{ name: 'house', title: 'Casa' }]);

  response = await fetch(`${base}/spaces/house/space.json`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).title, 'Casa');

  response = await fetch(`${base}/spaces/house/scene.glb`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /model\/gltf-binary/);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [4, 5, 6, 7]);

  response = await fetch(`${base}/spaces/unknown/space.json`);
  assert.equal(response.status, 404);

  response = await fetch(`${base}/spaces/house/..%2f..%2fdist%2findex.html`);
  assert.notEqual(response.status, 200);

  response = await fetch(`${base}/character/walker.glb`, { method: 'HEAD' });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '');
});
