import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { recoverSwap } from './lib/release.mjs';

const COMMANDS = {
  doctor: 'check or install Node, uv, Python venv, Blender 5.3 and the web viewer',
  draft: 'write a space config from a SketchUp file',
  build: 'export, bake, pack and publish a space',
  preview: 'build quickly and serve a space on localhost',
  version: 'print the installed version, optionally checking for updates',
  update: 'download and install the latest release',
};

function help() {
  const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
  return [
    'Usage: render-fit <command> [options]',
    '',
    'Commands:',
    ...Object.entries(COMMANDS).map(([name, description]) => `  ${name.padEnd(width)}  ${description}`),
    '',
    'Every command supports --help. See the README for options and --out.',
  ].join('\n');
}

export async function run(argv) {
  // An interrupted update leaves a journal next to the app: undo it before any
  // command runs, so no command acts on a mixture of old and new files. The
  // doctor child of a running update is exempt: its parent still owns the
  // journal until the update is confirmed or rolled back.
  if (process.env.RENDER_FIT_UPDATE_CHILD !== '1') {
    try {
      await recoverSwap();
    } catch (error) {
      process.stderr.write(`[render-fit] could not undo an interrupted update: ${error?.message ?? error}\n`);
      return 1;
    }
  }
  if (!argv.length) {
    process.stderr.write(`${help()}\n`);
    return 1;
  }
  const [command, ...rest] = argv;
  if (command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(`${help()}\n`);
    return 0;
  }
  if (command.startsWith('-')) {
    process.stderr.write(`[render-fit] unknown option: ${command}\n${help()}\n`);
    return 1;
  }
  if (!Object.hasOwn(COMMANDS, command)) {
    process.stderr.write(`[render-fit] unknown command: ${command}\n${help()}\n`);
    return 1;
  }
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'commands', `${command}.mjs`);
  const url = pathToFileURL(file).href;
  let module;
  try {
    module = await import(url);
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND' && (error.url === url || String(error.message).includes(url))) {
      process.stderr.write(`[render-fit] ${command} is not available yet\n`);
      return 1;
    }
    throw error;
  }
  if (typeof module.run !== 'function') {
    process.stderr.write(`[render-fit] ${command} has no run() entry\n`);
    return 1;
  }
  try {
    const code = await module.run(rest);
    return typeof code === 'number' ? code : 1;
  } catch (error) {
    process.stderr.write(`[render-fit] ${error?.message ?? error}\n`);
    return 1;
  }
}
