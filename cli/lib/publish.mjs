import {
  cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { acquireLock } from './lock.mjs';
import { pythonPath } from './run.mjs';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

function moveSync(src, dest, ops = {}) {
  const rename = ops.renameSync ?? renameSync;
  try {
    rename(src, dest);
  } catch (error) {
    if (error.code !== 'EXDEV') throw error;
    cpSync(src, dest, { recursive: true });
    (ops.rmSync ?? rmSync)(src, { recursive: true, force: true });
  }
}

function isDirectory(target) {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** Entry for one space in spaces/index.json, keeping the other entries and their order. */
export function upsertEntry(entries, entry) {
  if (!Array.isArray(entries)) throw new Error('spaces/index.json must be an array');
  if (entries.some((item) => item && item.name === entry.name)) {
    return entries.map((item) => (item && item.name === entry.name ? entry : item));
  }
  return [...entries, entry];
}

export function readIndex(file) {
  if (!existsSync(file)) return [];
  const entries = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(entries)) throw new Error(`${file} must hold an array`);
  return entries;
}

export function indexText(entries) {
  return `${JSON.stringify(entries, null, 1)}\n`;
}

export function writeIndex(entries, file) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, indexText(entries), 'utf8');
}

/** Put back the published space of a publish that was interrupted halfway through. */
export function recoverPrevious(layout, ops = {}) {
  const rename = ops.renameSync ?? renameSync;
  const remove = ops.rmSync ?? rmSync;
  if (isDirectory(layout.previous) && !isDirectory(layout.publicDir)) {
    mkdirSync(path.dirname(layout.publicDir), { recursive: true });
    moveSync(layout.previous, layout.publicDir, ops);
  }
  remove(layout.previous, { recursive: true, force: true });
}

/**
 * Publish work/out atomically: keep the old space until the new one and the
 * index are in place, and restore it if either move fails.
 */
export function publish(layout, name, ops = {}) {
  const remove = ops.rmSync ?? rmSync;
  let lock = null;
  try {
    mkdirSync(layout.spacesDir, { recursive: true });
    if (layout.indexLock) {
      lock = acquireLock(layout.indexLock, { blocking: true, python: ops.python ?? pythonPath(layout.root) });
    }
    recoverPrevious(layout, ops);
    if (layout.index) {
      const space = JSON.parse(readFileSync(path.join(layout.out, 'space.json'), 'utf8'));
      const entry = { name, title: space.title || name };
      const entries = upsertEntry(readIndex(layout.index), entry);
      writeIndex(entries, layout.workIndex);
    }
    // Nothing may interrupt the moves below: the publishes space and its index
    // have to land together, as the shell version did with its trapped signals.
    const ignore = () => {};
    for (const signal of SIGNALS) process.on(signal, ignore);
    try {
      if (isDirectory(layout.publicDir)) moveSync(layout.publicDir, layout.previous, ops);
      try {
        moveSync(layout.out, layout.publicDir, ops);
        if (layout.index) moveSync(layout.workIndex, layout.index, ops);
      } catch (error) {
        remove(layout.publicDir, { recursive: true, force: true });
        recoverPrevious(layout, ops);
        throw error;
      }
      remove(layout.previous, { recursive: true, force: true });
    } finally {
      for (const signal of SIGNALS) process.removeListener(signal, ignore);
    }
  } finally {
    lock?.release();
  }
}
