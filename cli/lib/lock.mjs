import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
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
const READY_TIMEOUT_MS = 1500;

function sleep(ms) {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

// The lock is an operating-system file lock held by a small helper process for
// as long as it lives: the OS releases it when that process ends, so a dead
// holder never leaves a stale lock and there is no reclaim race.
const HOLDER = `
import os, sys, time
path, mode, result, token = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
try:
    import signal
    for signame in ('SIGINT', 'SIGTERM', 'SIGHUP'):
        if hasattr(signal, signame):
            signal.signal(getattr(signal, signame), signal.SIG_IGN)
except Exception:
    pass
beat = result + '.beat'
def touch():
    open(beat, 'w').write('1')
touch()
open(result, 'w').write('ready')
last = time.time()
try:
    handle = open(path, 'a+b')
    if os.name == 'nt':
        import msvcrt
        while True:
            try:
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if mode != 'blocking':
                    open(result, 'w').write('busy')
                    sys.exit(0)
                if time.time() - last > 0.5:
                    touch()
                    last = time.time()
                time.sleep(0.05)
    else:
        import fcntl
        while True:
            try:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if mode != 'blocking':
                    open(result, 'w').write('busy')
                    sys.exit(0)
                if time.time() - last > 0.5:
                    touch()
                    last = time.time()
                time.sleep(0.05)
    handle.seek(0)
    handle.truncate()
    handle.write(token.encode('utf-8'))
    handle.flush()
except Exception:
    open(result, 'w').write('error')
    raise
open(result, 'w').write('ok')
sys.stdin.read()
`.trim();

function pythonCandidates(explicit) {
  return [...new Set([process.env.RENDER_FIT_PYTHON, explicit, 'python3', 'python'].filter(Boolean))];
}

/**
 * Cross-platform file lock held through an operating-system lock in a helper
 * process. Non-blocking by default; blocking waits for the current holder.
 */
export function acquireLock(file, { blocking = false, python } = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  const token = JSON.stringify({
    pid: process.pid,
    host: os.hostname(),
    token: `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    time: Date.now(),
  });
  const mode = blocking ? 'blocking' : 'nonblocking';
  const resultFile = `${file}.acquire-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  for (const interpreter of pythonCandidates(python)) {
    let child;
    try {
      child = spawn(interpreter, ['-I', '-c', HOLDER, file, mode, resultFile, token], {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
      });
    } catch {
      continue;
    }
    child.on('error', () => {
      // missing interpreters are skipped below
    });
    if (!child.pid) continue;
    child.unref();
    const started = Date.now();
    while (!existsSync(resultFile) && Date.now() - started < READY_TIMEOUT_MS) sleep(5);
    if (!existsSync(resultFile)) {
      try {
        child.kill('SIGKILL');
      } catch {
        // already gone
      }
      continue;
    }
    let outcome = 'ready';
    const deadline = Date.now() + 10000;
    for (;;) {
      try {
        outcome = readFileSync(resultFile, 'utf8').trim();
      } catch {
        outcome = 'ready';
      }
      if (outcome === 'ok' || outcome === 'busy' || outcome === 'error') break;
      if (!blocking && Date.now() > deadline) {
        outcome = 'timeout';
        break;
      }
      try {
        const beat = statSync(`${resultFile}.beat`).mtimeMs;
        if (Date.now() - beat > 5000) {
          outcome = 'stalled';
          break;
        }
      } catch {
        // heartbeat not written yet
      }
      sleep(5);
    }
    try {
      unlinkSync(resultFile);
      unlinkSync(`${resultFile}.beat`);
    } catch {
      // already gone
    }
    if (outcome === 'busy' || outcome === 'error' || outcome === 'timeout' || outcome === 'stalled') {
      try {
        child.kill('SIGKILL');
      } catch {
        // already gone
      }
      if (outcome === 'busy') throw new LockedError(`${file} is locked by another process`);
      const reasons = {
        error: 'lock helper failed',
        timeout: 'lock helper timed out',
        stalled: 'lock helper stopped responding',
      };
      throw new Error(`cannot lock ${file}: ${reasons[outcome]}`);
    }
    let released = false;
    return {
      path: file,
      token,
      release() {
        if (released) return;
        released = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // already gone
        }
      },
    };
  }
  throw new Error(`cannot lock ${file}: no python interpreter found`);
}
