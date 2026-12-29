// Version checks: installed version, semver comparison and manifest loading.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_MANIFEST_URL = 'https://raw.githubusercontent.com/maadeval/render-fit/main/latest.json';
export const MANIFEST_TIMEOUT_MS = 3000;

const MODULE_APP_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

// The app dir is $RENDER_FIT_HOME when set, else the checkout/install holding this module.
export function resolveAppDir(appDir) {
  if (appDir) return resolve(appDir);
  if (process.env.RENDER_FIT_HOME) return resolve(process.env.RENDER_FIT_HOME);
  return MODULE_APP_DIR;
}

export function resolveManifestUrl(manifestUrl) {
  return manifestUrl || process.env.RENDER_FIT_MANIFEST_URL || DEFAULT_MANIFEST_URL;
}

export function parseSemver(version) {
  if (typeof version !== 'string') throw new Error(`invalid semver: ${JSON.stringify(version)}`);
  const match = version.trim().replace(/^v/, '').match(
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/,
  );
  if (!match) throw new Error(`invalid semver: ${JSON.stringify(version)}`);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : [],
  };
}

// Standard semver precedence: -1 when a < b, 0 when equal, 1 when a > b.
export function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  const lp = left.prerelease;
  const rp = right.prerelease;
  if (!lp.length && !rp.length) return 0;
  if (!lp.length) return 1;
  if (!rp.length) return -1;
  const length = Math.max(lp.length, rp.length);
  for (let i = 0; i < length; i += 1) {
    if (i >= lp.length) return -1;
    if (i >= rp.length) return 1;
    const x = lp[i];
    const y = rp[i];
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return Number(x) < Number(y) ? -1 : 1;
    if (xNumeric) return -1;
    if (yNumeric) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export async function readInstalledVersion(appDir) {
  const dir = resolveAppDir(appDir);
  const pkgPath = join(dir, 'package.json');
  let raw;
  try {
    raw = await readFile(pkgPath, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${pkgPath}: ${err.message}`);
  }
  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch (err) {
    throw new Error(`invalid JSON in ${pkgPath}: ${err.message}`);
  }
  if (!pkg || typeof pkg.version !== 'string' || !pkg.version.trim()) {
    throw new Error(`no version in ${pkgPath}`);
  }
  const version = pkg.version.trim();
  parseSemver(version);
  return version;
}

// Fetch a URL as bytes: file:// reads the file, http(s) uses fetch with a timeout.
export async function fetchBytes(url, { timeoutMs = MANIFEST_TIMEOUT_MS, fetchImpl = globalThis.fetch, label = 'request' } = {}) {
  if (typeof url !== 'string' || !url.trim()) throw new Error(`${label}: missing URL`);
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label}: invalid URL ${url}`);
  }
  if (parsed.protocol === 'file:') {
    let filePath;
    try {
      filePath = fileURLToPath(parsed);
    } catch (err) {
      throw new Error(`${label}: invalid file URL ${url}: ${err.message}`);
    }
    try {
      return await readFile(filePath);
    } catch (err) {
      throw new Error(`${label}: cannot read ${url}: ${err.message}`);
    }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label}: unsupported URL protocol ${parsed.protocol}`);
  }
  if (typeof fetchImpl !== 'function') throw new Error(`${label}: fetch is not available`);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' });
    if (!response || !response.ok) {
      throw new Error(`${label}: HTTP ${response ? response.status : 'error'} for ${url}`);
    }
    return Buffer.from(await response.arrayBuffer());
  } catch (err) {
    if (timedOut) throw new Error(`${label}: timed out after ${timeoutMs} ms`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Load and validate a release manifest. Throws on network, parse or shape errors.
export async function loadManifest(url, options = {}) {
  const manifestUrl = resolveManifestUrl(url);
  const bytes = await fetchBytes(manifestUrl, { ...options, label: options.label || 'manifest' });
  let manifest;
  try {
    manifest = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    throw new Error(`manifest: invalid JSON from ${manifestUrl}: ${err.message}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`manifest: expected an object in ${manifestUrl}`);
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error(`manifest: missing version in ${manifestUrl}`);
  }
  const version = manifest.version.trim();
  parseSemver(version);
  if (typeof manifest.tarball !== 'string' || !manifest.tarball.trim()) {
    throw new Error(`manifest: missing tarball in ${manifestUrl}`);
  }
  if (typeof manifest.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(manifest.sha256.trim())) {
    throw new Error(`manifest: invalid sha256 in ${manifestUrl}`);
  }
  return {
    ...manifest,
    version,
    tarball: manifest.tarball.trim(),
    sha256: manifest.sha256.trim().toLowerCase(),
    notes: typeof manifest.notes === 'string' ? manifest.notes : '',
  };
}

// Best effort check: returns {installed, latest, updateAvailable} or {unknown: true, reason}.
export async function checkVersion({ appDir, manifestUrl, timeoutMs = MANIFEST_TIMEOUT_MS, fetchImpl } = {}) {
  try {
    const installed = await readInstalledVersion(appDir);
    const manifest = await loadManifest(resolveManifestUrl(manifestUrl), { timeoutMs, fetchImpl });
    const latest = manifest.version;
    return { installed, latest, updateAvailable: compareSemver(latest, installed) > 0 };
  } catch (err) {
    return { unknown: true, reason: err instanceof Error ? err.message : String(err) };
  }
}
