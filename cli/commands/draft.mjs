import { existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../lib/layout.mjs';
import { childEnv, pythonPath, runCommand } from '../lib/run.mjs';

const USAGE = `Usage: render-fit draft <file.skp> [name] [--force] [--out <dir>]

Writes <name>.json and exports work files.
  --force      overwrite an existing config
  --out <dir>  write <dir>/<name>.json and use <dir>/.work/<name>
               (default: repo spaces/<name>.json and work/<name>)
`;

export function parseDraftArgs(argv) {
  const options = { source: null, name: null, force: false, out: null, help: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--out') {
      if (index + 1 >= argv.length) throw new Error('--out needs a directory');
      options.out = argv[++index];
      if (!options.out) throw new Error('--out needs a directory');
    } else if (arg.startsWith('--out=')) {
      options.out = arg.slice('--out='.length);
      if (!options.out) throw new Error('--out needs a directory');
    }
    else if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`);
    else if (!options.source) options.source = arg;
    else if (!options.name) options.name = arg;
    else throw new Error(`unexpected argument: ${arg}`);
  }
  return options;
}

export async function run(argv) {
  let options;
  try {
    options = parseDraftArgs(argv);
  } catch (error) {
    process.stderr.write(`[render-fit] ${error.message}\n${USAGE}`);
    return 1;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (!options.source) {
    process.stderr.write(`[render-fit] missing SketchUp file\n${USAGE}`);
    return 1;
  }
  const python = pythonPath(ROOT);
  if (!existsSync(python)) {
    process.stderr.write(`[render-fit] Python virtual environment not found at ${python}; run render-fit doctor --install\n`);
    return 1;
  }
  const args = ['-I', path.join(ROOT, 'scripts', 'draft_space.py'), options.source];
  if (options.name) args.push(options.name);
  if (options.force) args.push('--force');
  if (options.out) args.push('--out', path.resolve(options.out));
  const result = runCommand(python, args, { cwd: process.cwd(), env: childEnv(), stdio: 'inherit' });
  if (result.error) {
    process.stderr.write(`[render-fit] cannot run Python: ${result.error.message}\n`);
    return 1;
  }
  return result.status ?? 1;
}
