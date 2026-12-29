import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFile(path.join(root, rel), 'utf8');
const readBytes = (rel) => readFile(path.join(root, rel));

function frontmatter(text, label) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  assert.ok(match, `${label} starts with --- frontmatter`);
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0) fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { fields, body: text.slice(match[0].length) };
}

const LOCAL_SKILL = '~/.local/render-fit/skill/SKILL.md';
const WINDOWS_SKILL = '%LOCALAPPDATA%\\render-fit\\skill\\SKILL.md';
const WINDOWS_SKILL_ESCAPED = '%LOCALAPPDATA%\\\\render-fit\\\\skill\\\\SKILL.md';
const MAC_INSTALL = 'curl -fsSL https://raw.githubusercontent.com/maadeval/render-fit/main/install.sh | sh';
const WIN_INSTALL = 'irm https://raw.githubusercontent.com/maadeval/render-fit/main/install.ps1 | iex';

test('skill/SKILL.md carries Agent Skills frontmatter for render-fit', async () => {
  const skill = await read('skill/SKILL.md');
  const { fields } = frontmatter(skill, 'skill/SKILL.md');
  assert.equal(fields.name, 'render-fit');
  assert.ok(fields.description && fields.description.length > 0, 'description is present');
  assert.match(fields.description, /SketchUp|\.skp/i);
  assert.match(fields.description, /walk/i);
  assert.match(fields.description, /reopen|built/i);
});

test('skill/SKILL.md names every CLI command and flag in the Contract', async () => {
  const skill = await read('skill/SKILL.md');
  for (const command of ['doctor', 'draft', 'build', 'preview', 'version', 'update']) {
    assert.match(skill, new RegExp(`render-fit ${command}\\b`), `mentions render-fit ${command}`);
  }
  const invocations = [
    ['doctor --json', /render-fit doctor --json/],
    ['doctor --install', /render-fit doctor --install/],
    ['draft --out', /render-fit draft\s+<file\.skp>[^\n]*--out\s+<dir>/],
    ['preview --out on a config', /render-fit preview\s+<dir>\/<name>\.json\s+--out\s+<dir>/],
    ['preview on a built directory', /render-fit preview\s+<dir>(?=[\s`)\n]|$)/m],
    ['build --preview', /render-fit build\s+<dir>\/<name>\.json\s+--preview\s+--out\s+<dir>/],
    ['build --out', /render-fit build\s+<dir>\/<name>\.json\s+--out\s+<dir>/],
    ['version --check', /render-fit version --check/],
    ['update', /render-fit update\b/],
  ];
  for (const [label, pattern] of invocations) {
    assert.match(skill, pattern, `SKILL.md contains ${label}`);
  }
});

test('skill/SKILL.md tells the agent how to install a missing CLI on macOS and Windows', async () => {
  const skill = await read('skill/SKILL.md');
  assert.ok(skill.includes(MAC_INSTALL), 'macOS installer line');
  assert.ok(skill.includes(WIN_INSTALL), 'Windows installer line');
  assert.match(skill, /\binstall\.sh\b/, 'local checkout install.sh');
  assert.match(skill, /\binstall\.ps1\b/, 'local checkout install.ps1');
});

test('skill/SKILL.md starts with the version check and update flow', async () => {
  const skill = await read('skill/SKILL.md');
  const versionAt = skill.indexOf('render-fit version --check');
  const doctorAt = skill.indexOf('render-fit doctor');
  const draftAt = skill.indexOf('render-fit draft');
  assert.ok(versionAt > 0, 'version check is present');
  assert.ok(doctorAt > versionAt, 'version check precedes doctor');
  assert.ok(draftAt > doctorAt, 'doctor precedes draft');
  assert.match(skill, /whether to download/i, 'asks the person whether to download a newer version');
  assert.match(skill, /update/i, 'runs render-fit update on yes');
  assert.match(skill, /SKILL\.md/, 're-reads the refreshed SKILL.md path');
  assert.match(skill, /unknown/i, 'handles an unknown version check');
  assert.match(skill, /not ask again/i, 'does not ask again on no');
});

test('skill/SKILL.md documents the --out folder layout', async () => {
  const skill = await read('skill/SKILL.md');
  for (const fragment of ['<dir>/<name>.json', '<dir>/<name>/', '<dir>/.work/<name>/']) {
    assert.ok(skill.includes(fragment), `layout mentions ${fragment}`);
  }
  assert.match(skill, /space\.json/, 'published space folder contains space.json');
  assert.match(skill, /blender\.log/, 'work folder contains blender.log');
});

test('skill/SKILL.md asks for the destination every conversion and asks one question at preview', async () => {
  const skill = await read('skill/SKILL.md');
  assert.match(skill, /where to save/i);
  assert.match(skill, /every (?:time|conversion)/i);
  assert.match(skill, /place names|framing/i);
  assert.match(skill, /sun/i);
  assert.match(skill, /doors/i);
  assert.match(skill, /materials/i);
  assert.match(skill, /5\s*[–-]\s*12 minutes/, 'mentions the full build duration');
  assert.match(skill, /memory/i);
  assert.match(skill, /localhost/i);
});

test('plugins/render-fit/skills/render-fit/SKILL.md is byte-identical to skill/SKILL.md', async () => {
  const source = await readBytes('skill/SKILL.md');
  const plugin = await readBytes('plugins/render-fit/skills/render-fit/SKILL.md');
  assert.ok(source.equals(plugin), 'plugin SKILL.md must be the same bytes as skill/SKILL.md');
});

test('plugins/render-fit/commands/render-fit.md is a Claude command that loads the skill', async () => {
  const text = await read('plugins/render-fit/commands/render-fit.md');
  const { fields, body } = frontmatter(text, 'plugins/render-fit/commands/render-fit.md');
  assert.ok(fields.description, 'description in frontmatter');
  assert.ok(fields['argument-hint'], 'argument-hint in frontmatter');
  assert.match(body, /\$ARGUMENTS/, 'passes the arguments');
  assert.ok(text.includes('skill/SKILL.md'), 'points at the bundled skill');
});

const wrappers = [
  {
    file: 'wrappers/commands/claude-render-fit.md',
    key: '$ARGUMENTS',
    frontmatter: ['description', 'argument-hint'],
  },
  {
    file: 'wrappers/commands/opencode-render-fit.md',
    key: '$ARGUMENTS',
    frontmatter: [],
  },
  {
    file: 'wrappers/commands/gemini-render-fit.toml',
    key: '{{args}}',
    toml: true,
  },
  {
    file: 'wrappers/commands/pi-render-fit.md',
    key: '$ARGUMENTS',
    frontmatter: ['description'],
  },
];

for (const wrapper of wrappers) {
  test(`${wrapper.file} loads the installed skill and passes its arguments`, async () => {
    const text = await read(wrapper.file);
    const normalized = text.replaceAll('\\\\', '\\');
    assert.ok(normalized.includes(LOCAL_SKILL), `mentions ${LOCAL_SKILL}`);
    assert.ok(normalized.includes(WINDOWS_SKILL), `mentions ${WINDOWS_SKILL}`);
    assert.ok(text.includes(wrapper.key), `uses ${wrapper.key}`);
    if (wrapper.toml) {
      assert.match(text, /^description\s*=\s*"/m, 'description key');
      const prompt = /^prompt\s*=\s*"""\r?\n([\s\S]*?)\r?\n"""\s*$/m.exec(text);
      assert.ok(prompt, 'prompt = """...""" block');
      assert.ok(prompt[1].includes(wrapper.key), 'prompt contains {{args}}');
      assert.ok(prompt[1].replaceAll('\\\\', '\\').includes(WINDOWS_SKILL), 'prompt mentions Windows skill path');
      assert.ok(text.includes(WINDOWS_SKILL_ESCAPED) || normalized.includes(WINDOWS_SKILL), 'valid TOML escaping');
    } else {
      const { fields, body } = frontmatter(text, wrapper.file);
      for (const key of wrapper.frontmatter) {
        assert.ok(fields[key], `${wrapper.file} has frontmatter ${key}`);
      }
      assert.ok(body.includes(wrapper.key), `body uses ${wrapper.key}`);
    }
  });
}

test('.claude-plugin/marketplace.json declares the render-fit plugin marketplace', async () => {
  const market = JSON.parse(await read('.claude-plugin/marketplace.json'));
  assert.equal(market.name, 'render-fit-marketplace');
  assert.ok(market.owner, 'owner is present');
  if (typeof market.owner === 'object') {
    assert.ok(market.owner.name || market.owner.email, 'owner has a name or email');
  }
  assert.ok(Array.isArray(market.plugins), 'plugins is an array');
  assert.equal(market.plugins.length, 1);
  const [entry] = market.plugins;
  assert.equal(entry.name, 'render-fit');
  assert.equal(entry.source, './plugins/render-fit');
  assert.equal(typeof entry.description, 'string');
  assert.ok(entry.description.length > 0, 'plugin entry has a description');
});

test('plugins/render-fit/.claude-plugin/plugin.json matches package.json version', async () => {
  const plugin = JSON.parse(await read('plugins/render-fit/.claude-plugin/plugin.json'));
  const pkg = JSON.parse(await read('package.json'));
  assert.equal(plugin.name, 'render-fit');
  assert.equal(plugin.version, pkg.version);
  assert.equal(typeof plugin.description, 'string');
  assert.ok(plugin.description.length > 0, 'description is present');
  assert.ok(plugin.author, 'author is present');
  if (typeof plugin.author === 'object') {
    assert.ok(plugin.author.name, 'author has a name');
  }
});
