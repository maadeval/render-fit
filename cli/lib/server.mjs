import { spawn } from 'node:child_process';
import {
  createReadStream, existsSync, readFileSync, readdirSync, statSync,
} from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT } from './layout.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.bin': 'application/octet-stream',
  '.hdr': 'application/octet-stream',
};

function isDirectory(target) {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target) {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}

/** Built spaces in a directory: each immediate subfolder with space.json, or the folder itself. */
export function findSpaces(inputPath) {
  const dir = path.resolve(inputPath);
  if (!isDirectory(dir)) throw new Error(`${inputPath} is not a directory`);
  if (isFile(path.join(dir, 'space.json'))) {
    return [{ name: path.basename(dir), dir }];
  }
  const spaces = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const spaceDir = path.join(dir, entry.name);
    if (isFile(path.join(spaceDir, 'space.json'))) spaces.push({ name: entry.name, dir: spaceDir });
  }
  return spaces;
}

export function spaceTitle(space) {
  try {
    const info = JSON.parse(readFileSync(path.join(space.dir, 'space.json'), 'utf8'));
    return info.title || space.name;
  } catch {
    return space.name;
  }
}

export function openBrowser(url, platform = process.platform) {
  const options = { stdio: 'ignore', detached: true };
  let child;
  try {
    if (platform === 'darwin') child = spawn('open', [url], options);
    else if (platform === 'win32') child = spawn('cmd', ['/c', 'start', '', url], options);
    else child = spawn('xdg-open', [url], options);
    child.on('error', () => {});
    child.unref();
  } catch {
    // Opening the browser is best effort.
  }
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  if (body === undefined) res.end();
  else res.end(body);
}

function serveFile(req, res, file) {
  if (!isFile(file)) return send(res, 404, 'not found\n', { 'content-type': 'text/plain; charset=utf-8' });
  const size = statSync(file).size;
  const headers = {
    'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': size,
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(file);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

export function startServer({ distDir = path.join(ROOT, 'web', 'dist'), spaces = [], port = 0, host = '127.0.0.1' } = {}) {
  const byName = new Map(spaces.map((space) => [space.name, path.resolve(space.dir)]));
  const dist = path.resolve(distDir);
  const server = http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return send(res, 405, 'method not allowed\n', { 'content-type': 'text/plain; charset=utf-8' });
      }
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      } catch {
        return send(res, 400, 'bad request\n', { 'content-type': 'text/plain; charset=utf-8' });
      }
      if (pathname === '/spaces/index.json') {
        const entries = spaces.map((space) => ({ name: space.name, title: spaceTitle(space) }));
        const body = `${JSON.stringify(entries, null, 1)}\n`;
        return send(res, 200, req.method === 'HEAD' ? undefined : body, {
          'content-type': TYPES['.json'],
          'content-length': Buffer.byteLength(body),
        });
      }
      if (pathname.startsWith('/spaces/')) {
        const rest = pathname.slice('/spaces/'.length);
        const slash = rest.indexOf('/');
        if (slash <= 0) return send(res, 404, 'not found\n', { 'content-type': 'text/plain; charset=utf-8' });
        const name = rest.slice(0, slash);
        const inner = rest.slice(slash + 1);
        const dir = byName.get(name);
        if (!dir) return send(res, 404, 'not found\n', { 'content-type': 'text/plain; charset=utf-8' });
        const target = path.resolve(dir, inner);
        if (target !== dir && !target.startsWith(dir + path.sep)) {
          return send(res, 404, 'not found\n', { 'content-type': 'text/plain; charset=utf-8' });
        }
        return serveFile(req, res, target);
      }
      const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const target = path.resolve(dist, relative);
      if (target !== dist && !target.startsWith(dist + path.sep)) {
        return send(res, 404, 'not found\n', { 'content-type': 'text/plain; charset=utf-8' });
      }
      const file = isDirectory(target) ? path.join(target, 'index.html') : target;
      return serveFile(req, res, file);
    } catch {
      send(res, 500, 'server error\n', { 'content-type': 'text/plain; charset=utf-8' });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const actual = server.address().port;
      resolve({
        server,
        port: actual,
        url: `http://localhost:${actual}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
