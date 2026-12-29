import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFile(path.join(root, rel), 'utf8');

const MAC_INSTALL = 'curl -fsSL https://raw.githubusercontent.com/maadeval/render-fit/main/install.sh | sh';
const WIN_INSTALL = 'irm https://raw.githubusercontent.com/maadeval/render-fit/main/install.ps1 | iex';

test('AGENTS.md points agents at the feature doc, CLI entry and skill source', async () => {
  const agents = await read('AGENTS.md');
  assert.ok(agents.includes('odd/tasks/share-render-fit.md'), 'names the feature document');
  assert.ok(agents.includes('bin/render-fit.mjs'), 'names the CLI entry');
  assert.ok(agents.includes('skill/SKILL.md'), 'names the skill source');
});

test('README.md keeps its existing sections and commands', async () => {
  const readme = await read('README.md');
  for (const heading of ['## Setup', '## Use', '## Add a space', '## Heavy models', '## Check', '## Limits']) {
    assert.ok(readme.includes(heading), `keeps ${heading}`);
  }
  for (const command of [
    'npm install',
    'npm run draft -- input/house.skp',
    'npm run space -- spaces/house.json --preview',
    'npm run space -- spaces/house.json',
    'npm run dev',
    'npm run build',
  ]) {
    assert.ok(readme.includes(command), `keeps ${command}`);
  }
});

test('README.md documents sharing render-fit with an agent', async () => {
  const readme = await read('README.md');
  const at = readme.indexOf('## Share with an agent');
  assert.ok(at >= 0, 'has a "Share with an agent" section');
  const section = readme.slice(at);
  assert.ok(section.includes('/plugin marketplace add maadeval/render-fit'), 'Claude Code marketplace add');
  assert.ok(
    section.includes('/plugin install render-fit@render-fit-marketplace'),
    'Claude Code plugin install',
  );
  assert.ok(section.includes(MAC_INSTALL), 'macOS installer sentence');
  assert.ok(section.includes(WIN_INSTALL), 'Windows installer sentence');
  assert.ok(section.includes('/render-fit'), 'names the /render-fit entry');
  assert.ok(section.includes('<dir>/<name>.json'), 'documents the config file');
  assert.ok(section.includes('<dir>/<name>/'), 'documents the published space folder');
  assert.ok(section.includes('<dir>/.work/<name>/'), 'documents the work folder');
  assert.ok(section.includes('render-fit version --check'), 'documents the version check');
  assert.ok(section.includes('render-fit update'), 'documents the update command');
});
