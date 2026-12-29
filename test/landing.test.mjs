import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPackedPath } from '../cli/lib/release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MAC_INSTALL = 'curl -fsSL https://raw.githubusercontent.com/maadeval/render-fit/main/install.sh | sh';
const WIN_INSTALL = 'irm https://raw.githubusercontent.com/maadeval/render-fit/main/install.ps1 | iex';
const CLAUDE_MARKET = '/plugin marketplace add maadeval/render-fit';
const CLAUDE_INSTALL = '/plugin install render-fit@render-fit-marketplace';

function collectKeys(obj, prefix = '') {
  const keys = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectKeys(v, full));
    } else if (Array.isArray(v)) {
      keys.push(`${full}[len=${v.length}]`);
      v.forEach((item, idx) => {
        if (item && typeof item === 'object') {
          keys.push(...collectKeys(item, `${full}[${idx}]`));
        }
      });
    } else {
      assert.equal(typeof v, 'string', `${full} must be a string`);
      assert.ok(v.trim().length > 0, `${full} must not be empty`);
      keys.push(full);
    }
  }
  return keys.sort();
}

function runNpm(script) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return new Promise((resolvePromise) => {
    const child = spawn(npmCmd, ['run', script], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('close', (exitCode) => resolvePromise({ exitCode, stdout, stderr }));
  });
}

test('S1: landing lives outside CLI release packing while keeping existing web/skill scripts intact', async () => {
  assert.equal(isPackedPath('landing/index.html'), false);
  assert.equal(isPackedPath('landing/public/spaces/atelier/scene.glb'), false);
  assert.equal(isPackedPath('web/index.html'), true);
  assert.equal(isPackedPath('skill/SKILL.md'), true);

  const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.dev, 'vite web');
  assert.equal(pkg.scripts.build, 'vite build web');
  assert.equal(pkg.scripts['landing:dev'], 'vite landing');
  assert.equal(pkg.scripts['landing:build'], 'vite build landing');
  assert.equal(pkg.scripts['landing:preview'], 'vite preview landing');
});

test('S2: self-hosted Geist Pixel fonts and Cycles pixel-art sticker PNGs exist with valid headers', async () => {
  for (const font of [
    'GeistPixel-Square.woff2',
    'GeistPixel-Grid.woff2',
    'GeistPixel-Line.woff2',
    'Geist-Variable.woff2',
    'GeistMono-Variable.woff2',
  ]) {
    const buf = await readFile(path.join(ROOT, 'landing/public/fonts', font));
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'wOF2', `${font} has WOFF2 signature`);
    assert.ok(buf.length > 5000, `${font} is non-trivial`);
  }
  await access(path.join(ROOT, 'landing/public/fonts/LICENSE.txt'));

  for (const sticker of ['hero-atelier.png', 'stage-skp.png', 'stage-cycles.png', 'stage-web.png']) {
    const buf = await readFile(path.join(ROOT, 'landing/public/stickers', sticker));
    assert.deepEqual(
      [...buf.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      `${sticker} has PNG signature`,
    );
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    assert.ok(width >= 400 && height >= 400, `${sticker} is upscaled crisp pixel-art (${width}x${height})`);
  }
});

test('S3: Cycles-baked Atelier Solar 3D demo space has required GLBs, lightmaps, probes, door and places', async () => {
  const spaceDir = path.join(ROOT, 'landing/public/spaces/atelier');
  const info = JSON.parse(await readFile(path.join(spaceDir, 'space.json'), 'utf8'));
  assert.equal(info.title, 'Atelier Solar');
  assert.ok(Array.isArray(info.places) && info.places.length >= 4, 'has at least 4 places');
  assert.ok(Array.isArray(info.doors) && info.doors.length >= 1, 'has automatic hinged door');
  assert.ok(Array.isArray(info.probes) && info.probes.length >= 2, 'has HDR reflection probes');
  assert.ok(info.drawing && info.drawing.size > 0, 'has flat CAD drawing metadata');

  for (const asset of [
    'scene.glb',
    'collision.glb',
    'lightmap.webp',
    'sunlight.webp',
    'probe-0.hdr',
    'drawing.bin',
  ]) {
    const s = await stat(path.join(spaceDir, asset));
    assert.ok(s.size > 100, `${asset} exists and is non-empty`);
  }
  const walker = await stat(path.join(ROOT, 'landing/public/character/walker.glb'));
  assert.ok(walker.size > 100_000, 'walker.glb character exists in landing/public');

  const css = await readFile(path.join(ROOT, 'landing/src/style.css'), 'utf8');
  const stickRule = css.match(/\.demo-stick\s*\{([^}]*)\}/)?.[1] || '';
  assert.ok(stickRule.includes('touch-action: none'), '.demo-stick enables touch dragging');
  assert.ok(!stickRule.includes('pointer-events: none'), '.demo-stick receives pointer events');
});

test('S4: bilingual ES/EN copy parity and exact per-agent install commands across macOS and Windows', async () => {
  const { COPY, AGENTS, getInstallSpec } = await import('../landing/src/i18n.js');
  const esKeys = collectKeys(COPY.es);
  const enKeys = collectKeys(COPY.en);
  assert.deepEqual(esKeys, enKeys, 'ES and EN translation dictionaries have identical structure');

  const agentIds = AGENTS.map((a) => a.id);
  assert.deepEqual(agentIds, ['claude', 'codex', 'opencode', 'pi', 'gemini']);

  const claudeMac = getInstallSpec('claude', 'macos', 'es');
  assert.ok(claudeMac.primaryCode.includes(CLAUDE_MARKET), 'Claude Code marketplace command');
  assert.ok(claudeMac.primaryCode.includes(CLAUDE_INSTALL), 'Claude Code plugin install command');
  assert.ok(claudeMac.altCode.includes(MAC_INSTALL), 'Claude Code macOS personal installer');
  assert.ok(claudeMac.agentPrompt.includes('https://github.com/maadeval/render-fit'), 'non-dev paste prompt');

  const claudeWin = getInstallSpec('claude', 'windows', 'en');
  assert.ok(claudeWin.altCode.includes(WIN_INSTALL), 'Claude Code Windows personal installer');

  const codexMac = getInstallSpec('codex', 'macos', 'en');
  assert.equal(codexMac.primaryCode, MAC_INSTALL);
  assert.ok(codexMac.invokeCommand.includes('$render-fit'), 'Codex invocation uses $render-fit');

  for (const id of ['opencode', 'pi', 'gemini']) {
    assert.equal(getInstallSpec(id, 'macos', 'es').primaryCode, MAC_INSTALL, `${id} macOS installer`);
    assert.equal(getInstallSpec(id, 'windows', 'en').primaryCode, WIN_INSTALL, `${id} Windows installer`);
    assert.equal(getInstallSpec(id, 'macos', 'es').invokeCommand, '/render-fit', `${id} /render-fit command`);
  }
});

test('S5: npm run landing:build produces standalone static bundle in landing/dist with code-split 3D viewer', async () => {
  const res = await runNpm('landing:build');
  assert.equal(res.exitCode, 0, `landing:build failed:\n${res.stdout}\n${res.stderr}`);
  const html = await readFile(path.join(ROOT, 'landing/dist/index.html'), 'utf8');
  assert.ok(html.includes('render-fit'), 'dist/index.html includes brand');
  await access(path.join(ROOT, 'landing/dist/fonts/GeistPixel-Square.woff2'));
  await access(path.join(ROOT, 'landing/dist/stickers/hero-atelier.png'));
  await access(path.join(ROOT, 'landing/dist/spaces/atelier/space.json'));
  await access(path.join(ROOT, 'landing/dist/character/walker.glb'));
  assert.ok(res.stdout.includes('demo-viewer'), 'Vite emits lazy code-split demo-viewer chunk');
});
