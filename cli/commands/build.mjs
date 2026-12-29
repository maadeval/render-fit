import { spawnSync } from 'node:child_process';
import {
  closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { ROOT, makeLayout } from '../lib/layout.mjs';
import { LockedError, acquireLock } from '../lib/lock.mjs';
import { publish, recoverPrevious } from '../lib/publish.mjs';
import {
  childEnv, humanSize, pythonPath, resolveBlender, runCommand, tailLines,
} from '../lib/run.mjs';

const USAGE = `Usage: render-fit build <config.json> [--preview] [--out <dir>]

Runs skp_export, check, texture_maps, Blender, encode_lightmap, pack_web and publish.
  --preview    quick lightmap (quarter size, 32 samples)
  --out <dir>  publish <dir>/<name>/ with work in <dir>/.work/<name>/
               (default: publish web/public/spaces/<name>/ and update its index)
`;

export function parseBuildArgs(argv) {
  const options = { config: null, preview: false, out: null, help: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--preview') options.preview = true;
    else if (arg === '--out') {
      if (index + 1 >= argv.length) throw new Error('--out needs a directory');
      options.out = argv[++index];
      if (!options.out) throw new Error('--out needs a directory');
    } else if (arg.startsWith('--out=')) {
      options.out = arg.slice('--out='.length);
      if (!options.out) throw new Error('--out needs a directory');
    }
    else if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`);
    else if (!options.config) options.config = arg;
    else throw new Error(`unexpected argument: ${arg}`);
  }
  return options;
}

function directorySize(target) {
  const info = statSync(target);
  if (!info.isDirectory()) return info.size;
  let total = 0;
  for (const entry of readdirSync(target)) total += directorySize(path.join(target, entry));
  return total;
}

function printSizes(dir, root) {
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir).sort().map((entry) => path.join(dir, entry));
  if (process.platform !== 'win32') {
    const relative = entries.map((entry) => path.relative(root, entry));
    const result = spawnSync('du', ['-ch', ...relative], { cwd: root, encoding: 'utf8' });
    if (!result.error && result.status === 0) {
      process.stdout.write(result.stdout);
      return;
    }
  }
  let total = 0;
  for (const full of entries) {
    const size = directorySize(full);
    total += size;
    process.stdout.write(`${humanSize(size)}\t${full}\n`);
  }
  process.stdout.write(`${humanSize(total)}\ttotal\n`);
}

function step(command, args, root, env) {
  const result = runCommand(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) {
    process.stderr.write(`[render-fit] cannot run ${command}: ${result.error.message}\n`);
    return 1;
  }
  return result.status ?? 1;
}

function fail(message) {
  process.stderr.write(`[render-fit] ${message}\n`);
  return 1;
}

export async function run(argv, { root = ROOT, cwd = process.cwd(), env = process.env } = {}) {
  let options;
  try {
    options = parseBuildArgs(argv);
  } catch (error) {
    process.stderr.write(`[render-fit] ${error.message}\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (!options.config) {
    process.stderr.write(`[render-fit] missing config\n${USAGE}`);
    return 1;
  }
  const config = path.resolve(cwd, options.config);
  const name = path.basename(config).replace(/\.json$/, '');
  if (!name) return fail(`cannot take a space name from ${options.config}`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(config, 'utf8'));
  } catch (error) {
    return fail(`cannot read config ${config}: ${error.message}`);
  }
  if (!parsed || typeof parsed.source !== 'string') return fail(`${config}: "source" is missing`);
  const source = path.isAbsolute(parsed.source) ? path.normalize(parsed.source) : path.resolve(root, parsed.source);
  const layout = makeLayout({ root, name, out: options.out ? path.resolve(cwd, options.out) : null });
  const python = pythonPath(root);
  const child = childEnv(env);
  const previewArgs = options.preview ? ['--preview'] : [];

  mkdirSync(layout.work, { recursive: true });
  let lock;
  try {
    lock = acquireLock(layout.buildLock, { python });
  } catch (error) {
    if (error instanceof LockedError || error.code === 'ELOCKED') {
      process.stderr.write(`${name} is already being built\n`);
      return 1;
    }
    throw error;
  }

  try {
    recoverPrevious(layout);
    rmSync(layout.out, { recursive: true, force: true });
    mkdirSync(layout.out, { recursive: true });

    const steps = [
      [python, ['-I', path.join(root, 'scripts', 'skp_export.py'), source, layout.work]],
      [python, ['-I', path.join(root, 'scripts', 'check_space.py'), config, layout.work]],
      [python, ['-I', path.join(root, 'scripts', 'texture_maps.py'), layout.work]],
    ];
    for (const [command, args] of steps) {
      const status = step(command, args, root, child);
      if (status !== 0) return status;
    }

    const blender = resolveBlender({ root, env, platform: process.platform });
    if (!blender) return fail('Blender 5.3 not found; set BLENDER or run render-fit doctor --install');
    mkdirSync(layout.work, { recursive: true });
    const log = layout.log;
    const fd = openSync(log, 'w');
    let blenderResult;
    try {
      blenderResult = spawnSync(blender, [
        '-b', '--factory-startup', '--python-exit-code', '1',
        '-P', path.join(root, 'blender', 'build.py'),
        '--', config, layout.work, layout.out, ...previewArgs,
      ], {
        cwd: root,
        env: child,
        stdio: ['ignore', fd, fd],
      });
    } finally {
      closeSync(fd);
    }
    if (blenderResult.error) {
      try {
        writeFileSync(log, `${readFileSync(log, 'utf8')}[render-fit] ${blenderResult.error.message}\n`, 'utf8');
      } catch {
        // The log may not exist if Blender could not be opened.
      }
    }
    if (blenderResult.error || blenderResult.status !== 0) {
      const lines = tailLines(log, 20, readFileSync);
      if (lines.length) process.stdout.write(`${lines.join('\n')}\n`);
      const relativeLog = path.relative(root, log);
      const shownLog = relativeLog && !relativeLog.startsWith('..') && !path.isAbsolute(relativeLog) ? relativeLog : log;
      process.stderr.write(`Blender failed, full log in ${shownLog}\n`);
      return 1;
    }
    for (const line of readFileSync(log, 'utf8').split(/\r?\n/)) {
      if (line.startsWith('[')) process.stdout.write(`${line}\n`);
    }

    const status = step(python, ['-I', path.join(root, 'scripts', 'encode_lightmap.py'), layout.work, layout.out], root, child);
    if (status !== 0) return status;
    const packed = step(process.execPath, [path.join(root, 'scripts', 'pack_web.mjs'), layout.out], root, child);
    if (packed !== 0) return packed;

    try {
      publish(layout, name);
    } catch (error) {
      return fail(error.message);
    }

    printSizes(layout.publicDir, root);

    const warning = [
      'import sys',
      'import numpy as np',
      'sys.path.insert(0, sys.argv[1])',
      'from skp_export import TRIANGLES',
      'placed = len(np.load(sys.argv[2])["front"])',
      'if placed > TRIANGLES:',
      '    print(f"warning: {placed} triangles placed, over the budget of {TRIANGLES} even after simplifying: the page may be slow")',
    ].join('\n');
    const warned = step(python, ['-I', '-c', warning, path.join(root, 'scripts'), path.join(layout.work, 'geometry.npz')], root, child);
    return warned === 0 ? 0 : warned;
  } finally {
    lock.release();
  }
}
