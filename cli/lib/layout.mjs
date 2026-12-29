import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Where a build/draft reads and writes for a space, in the repo or under --out. */
export function makeLayout({ root = ROOT, name, out = null } = {}) {
  if (!name) throw new Error('a space name is required');
  if (out) {
    const outDir = path.resolve(out);
    const work = path.join(outDir, '.work', name);
    return {
      kind: 'out',
      root,
      name,
      outDir,
      work,
      out: path.join(work, 'out'),
      publicDir: path.join(outDir, name),
      spacesDir: outDir,
      index: null,
      workIndex: path.join(work, 'index.json'),
      indexLock: null,
      buildLock: path.join(work, 'build.lock'),
      previous: path.join(work, 'previous'),
      log: path.join(work, 'blender.log'),
    };
  }
  const work = path.join(root, 'work', name);
  const spacesDir = path.join(root, 'web', 'public', 'spaces');
  return {
    kind: 'repo',
    root,
    name,
    outDir: null,
    work,
    out: path.join(work, 'out'),
    publicDir: path.join(spacesDir, name),
    spacesDir,
    index: path.join(spacesDir, 'index.json'),
    workIndex: path.join(work, 'index.json'),
    indexLock: path.join(root, 'work', 'index.lock'),
    buildLock: path.join(work, 'build.lock'),
    previous: path.join(work, 'previous'),
    log: path.join(work, 'blender.log'),
  };
}

/** Config and work destinations of `render-fit draft` (mirrors scripts/draft_space.py). */
export function draftLayout({ root = ROOT, name, out = null } = {}) {
  if (!name) throw new Error('a space name is required');
  if (out) {
    const outDir = path.resolve(out);
    return {
      configDir: outDir,
      config: path.join(outDir, `${name}.json`),
      work: path.join(outDir, '.work', name),
    };
  }
  return {
    configDir: path.join(root, 'spaces'),
    config: path.join(root, 'spaces', `${name}.json`),
    work: path.join(root, 'work', name),
  };
}
