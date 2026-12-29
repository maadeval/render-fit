import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Environment for child scripts, with the CLI's own Node directory first on PATH. */
export function childEnv(base = process.env, platform = process.platform) {
  const env = { ...base };
  const key = Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH';
  const nodeDir = path.dirname(process.execPath);
  const current = env[key] ?? '';
  env[key] = current ? `${nodeDir}${path.delimiter}${current}` : nodeDir;
  return env;
}

export function pythonPath(root) {
  return process.platform === 'win32'
    ? path.join(root, '.venv', 'Scripts', 'python.exe')
    : path.join(root, '.venv', 'bin', 'python');
}

export function runCommand(command, args, { cwd, env = childEnv(), stdio = 'inherit' } = {}) {
  return spawnSync(command, args, { cwd, env, stdio, encoding: stdio === 'inherit' ? undefined : 'utf8' });
}

function findOnPath(name, env, platform) {
  const key = Object.keys(env).find((entry) => entry.toLowerCase() === 'path');
  if (!key) return null;
  const extensions = platform === 'win32'
    ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  const names = platform === 'win32' && !path.extname(name)
    ? extensions.map((extension) => `${name}${extension.toLowerCase()}`)
    : [name];
  for (const dir of (env[key] ?? '').split(path.delimiter).filter(Boolean)) {
    for (const candidate of names) {
      const full = path.join(dir, candidate);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

/** BLENDER env, then the user's portable install, then PATH, then /Applications on macOS. */
export function resolveBlender({ root, env = process.env, platform = process.platform } = {}) {
  if (env.BLENDER) {
    if (platform === 'darwin' && env.BLENDER.endsWith('.app')) {
      return path.join(env.BLENDER, 'Contents', 'MacOS', 'Blender');
    }
    return env.BLENDER;
  }
  const home = env.RENDER_FIT_HOME || (platform === 'win32'
    ? path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'render-fit')
    : path.join(os.homedir(), '.local', 'render-fit'));
  const portable = platform === 'win32'
    ? [
      path.join(home, 'Blender', 'blender.exe'),
      path.join(home, 'blender', 'blender.exe'),
      path.join(home, 'tools', 'blender', 'blender.exe'),
      path.join(home, 'Blender Foundation', 'Blender 5.3', 'blender.exe'),
    ]
    : platform === 'darwin'
      ? [
        path.join(home, 'Blender.app', 'Contents', 'MacOS', 'Blender'),
        path.join(home, 'blender', 'Blender.app', 'Contents', 'MacOS', 'Blender'),
        path.join(home, 'tools', 'blender', 'Blender.app', 'Contents', 'MacOS', 'Blender'),
        path.join(home, 'tools', 'Blender.app', 'Contents', 'MacOS', 'Blender'),
      ]
      : [
        path.join(home, 'blender', 'blender'),
        path.join(home, 'tools', 'blender', 'blender'),
      ];
  for (const candidate of portable) {
    if (existsSync(candidate)) return candidate;
  }
  const onPath = findOnPath(platform === 'win32' ? 'blender.exe' : 'blender', env, platform);
  if (onPath) return onPath;
  if (platform === 'darwin') {
    const mac = '/Applications/Blender.app/Contents/MacOS/Blender';
    if (existsSync(mac)) return mac;
  }
  return null;
}

export function tailLines(file, count, readFileSync) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-count);
}

export function humanSize(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  const units = ['K', 'M', 'G', 'T'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)}${units[index]}`;
}
