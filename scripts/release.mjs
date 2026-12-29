#!/usr/bin/env node
// Pack the app files into dist/render-fit-<version>.tar.gz and write dist/latest.json.
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { buildRelease } from '../cli/lib/release.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const options = {
    rootDir: process.env.RENDER_FIT_RELEASE_ROOT || REPO_ROOT,
    distDir: process.env.RENDER_FIT_RELEASE_DIST || null,
    version: null,
    notes: process.env.RENDER_FIT_RELEASE_NOTES,
    tarballUrl: process.env.RENDER_FIT_RELEASE_TARBALL_URL,
    tag: process.env.RENDER_FIT_RELEASE_TAG,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[i];
    };
    if (arg === '--root') options.rootDir = next();
    else if (arg === '--dist') options.distDir = next();
    else if (arg === '--version') options.version = next();
    else if (arg === '--notes') options.notes = next();
    else if (arg === '--tarball-url') options.tarballUrl = next();
    else if (arg === '--tag') options.tag = next();
    else if (arg === '--help' || arg === '-h') {
      console.log('[release] usage: node scripts/release.mjs [--root <dir>] [--dist <dir>] [--version <semver>] [--notes <text>]');
      process.exit(0);
    } else {
      throw new Error(`unknown option ${arg}`);
    }
  }
  options.rootDir = resolve(options.rootDir);
  options.distDir = options.distDir ? resolve(options.distDir) : join(options.rootDir, 'dist');
  return options;
}

try {
  const options = parseArgs(process.argv.slice(2));
  const result = await buildRelease({
    rootDir: options.rootDir,
    distDir: options.distDir,
    version: options.version,
    tarballUrl: options.tarballUrl,
    tag: options.tag,
    notes: options.notes,
  });
  console.log(`[release] tarball: ${result.tarballPath}`);
  console.log(`[release] sha256: ${result.sha256}`);
  console.log(JSON.stringify(result.manifest));
} catch (err) {
  console.error(`[release] error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
