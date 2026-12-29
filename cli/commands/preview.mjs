import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { ROOT, makeLayout } from '../lib/layout.mjs';
import { findSpaces, openBrowser, startServer } from '../lib/server.mjs';
import { run as runBuild } from './build.mjs';

const USAGE = `Usage: render-fit preview <path> [--out <dir>]

A .json config is built quickly (--preview) and served; a directory serves the
built spaces inside it (<dir>/<name>/space.json, or the folder itself).
  --out <dir>  where to build when <path> is a config (same as build)
`;

export function parsePreviewArgs(argv) {
  const options = { target: null, out: null, help: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--out') {
      if (index + 1 >= argv.length) throw new Error('--out needs a directory');
      options.out = argv[++index];
      if (!options.out) throw new Error('--out needs a directory');
    } else if (arg.startsWith('--out=')) {
      options.out = arg.slice('--out='.length);
      if (!options.out) throw new Error('--out needs a directory');
    }
    else if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`);
    else if (!options.target) options.target = arg;
    else throw new Error(`unexpected argument: ${arg}`);
  }
  return options;
}

function fail(message) {
  process.stderr.write(`[render-fit] ${message}\n`);
  return 1;
}

export async function run(argv, { root = ROOT, cwd = process.cwd() } = {}) {
  let options;
  try {
    options = parsePreviewArgs(argv);
  } catch (error) {
    process.stderr.write(`[render-fit] ${error.message}\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (!options.target) {
    process.stderr.write(`[render-fit] missing path\n${USAGE}`);
    return 1;
  }
  const target = path.resolve(cwd, options.target);
  if (!existsSync(target)) return fail(`${options.target} does not exist`);

  let spaces;
  if (/\.json$/i.test(target)) {
    const out = options.out ? path.resolve(cwd, options.out) : null;
    const buildArgs = [target, '--preview', ...(out ? ['--out', out] : [])];
    const status = await runBuild(buildArgs, { root, cwd });
    if (status !== 0) return status;
    const name = path.basename(target).replace(/\.json$/, '');
    const layout = makeLayout({ root, name, out });
    if (!existsSync(path.join(layout.publicDir, 'space.json'))) {
      return fail(`no built space found at ${layout.publicDir}`);
    }
    spaces = [{ name, dir: layout.publicDir }];
  } else {
    if (options.out) return fail('--out only applies to a .json config');
    if (!statSync(target).isDirectory()) return fail(`${options.target} is neither a directory nor a .json config`);
    spaces = findSpaces(target);
    if (!spaces.length) return fail(`no built space found in ${target}`);
  }

  const served = await startServer({ distDir: path.join(root, 'web', 'dist'), spaces, port: 0 });
  process.stdout.write(`[render-fit] serving ${served.url}\n`);
  if (process.env.RENDER_FIT_NO_OPEN !== '1') openBrowser(served.url);
  await new Promise((resolve) => {
    const stop = () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      served.close().then(resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}
