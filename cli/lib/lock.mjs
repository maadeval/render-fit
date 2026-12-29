import {
  closeSync, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export class LockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LockedError';
    this.code = 'ELOCKED';
  }
}

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleep(ms) {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function readHolder(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isStale(file, holder) {
  if (holder && Number.isInteger(holder.pid)) {
    const local = !holder.host || holder.host === os.hostname();
    return local && !pidAlive(holder.pid);
  }
  try {
    return Date.now() - statSync(file).mtimeMs > 1000;
  } catch {
    return true;
  }
}

// Take a stale lock away without racing another process that does the same:
// the file is renamed to a private tombstone first (only one rename wins), and
// the tombstone is dropped only when it still holds the stale snapshot; a lock
// created in between is put back with link() so no fresh owner loses it.
function reclaimStale(file) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  if (!isStale(file, readHolder(file))) return;
  const tomb = `${file}.stale-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  try {
    renameSync(file, tomb);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  let moved = null;
  try {
    moved = readFileSync(tomb, 'utf8');
  } catch {
    moved = null;
  }
  if (moved !== raw) {
    try {
      linkSync(tomb, file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  try {
    unlinkSync(tomb);
  } catch {
    // already gone
  }
}

/**
 * Cross-platform file lock: the file holds the owner's pid so a lock left by a
 * dead process is recovered. Non-blocking by default; blocking polls.
 */
export function acquireLock(file, { blocking = false, poll = 50 } = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const content = JSON.stringify({ pid: process.pid, host: os.hostname(), token, time: Date.now() });
  for (;;) {
    try {
      const fd = openSync(file, 'wx');
      try {
        writeSync(fd, content);
      } finally {
        closeSync(fd);
      }
      let released = false;
      return {
        path: file,
        token,
        release() {
          if (released) return;
          released = true;
          try {
            const current = readHolder(file);
            if (current && current.token === token) unlinkSync(file);
          } catch {
            // Already removed by a recovery step.
          }
        },
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const holder = readHolder(file);
      if (isStale(file, holder)) {
        reclaimStale(file);
        sleep(poll);
        continue;
      }
      if (!blocking) {
        throw new LockedError(`${file} is locked by process ${holder?.pid ?? 'unknown'}`);
      }
      sleep(poll);
    }
  }
}
