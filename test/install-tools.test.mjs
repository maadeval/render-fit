import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import {
  TOOL_PINS,
  pinFor,
  parseNodeVersion,
  parseUvVersion,
  parseBlenderVersion,
  parseToolVersion,
  toolMatchesPin,
  toolReuseDecision,
  resolveAppDir,
} from '../cli/lib/tools.mjs'

test('resolveAppDir honours RENDER_FIT_HOME and platform defaults', () => {
  assert.equal(
    resolveAppDir({ home: '/home/person', env: { RENDER_FIT_HOME: '/custom/render-fit' }, platform: 'darwin' }),
    '/custom/render-fit',
  )
  assert.equal(
    resolveAppDir({ home: '/home/person', env: { RENDER_FIT_HOME: '/custom/render-fit' }, platform: 'win32' }),
    path.win32.resolve('/custom/render-fit'),
  )
  assert.equal(
    resolveAppDir({ home: '/home/person', env: {}, platform: 'darwin' }),
    path.posix.join('/home/person', '.local', 'render-fit'),
  )
  assert.equal(
    resolveAppDir({ home: '/home/person', env: {}, platform: 'linux' }),
    path.posix.join('/home/person', '.local', 'render-fit'),
  )
  assert.equal(
    resolveAppDir({
      home: 'C:\\Users\\Person',
      env: { LOCALAPPDATA: 'C:\\Users\\Person\\AppData\\Local' },
      platform: 'win32',
    }),
    'C:\\Users\\Person\\AppData\\Local\\render-fit',
  )
  assert.equal(
    resolveAppDir({ home: 'C:\\Users\\Person', env: {}, platform: 'win32' }),
    'C:\\Users\\Person\\AppData\\Local\\render-fit',
  )
  assert.equal(
    resolveAppDir({ appDir: '/explicit/app', home: '/home/person', env: { RENDER_FIT_HOME: '/custom' } }),
    path.resolve('/explicit/app'),
  )
})

test('pins record verified versions, URLs and sha256 for each supported platform', () => {
  assert.equal(TOOL_PINS.node.version, '26.15.1')
  assert.equal(TOOL_PINS.uv.version, '0.14.0')
  assert.equal(TOOL_PINS.blender.version, '5.3.1')
  assert.equal(TOOL_PINS.python, '3.13')

  assert.equal(
    pinFor('node', 'darwin', 'arm64').url,
    'https://nodejs.org/dist/v26.15.1/node-v26.15.1-darwin-arm64.tar.gz',
  )
  assert.equal(
    pinFor('node', 'win32', 'x64').url,
    'https://nodejs.org/dist/v26.15.1/node-v26.15.1-win-x64.zip',
  )
  assert.equal(
    pinFor('uv', 'darwin', 'arm64').url,
    'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-aarch64-apple-darwin.tar.gz',
  )
  assert.equal(
    pinFor('uv', 'win32', 'x64').url,
    'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip',
  )
  assert.equal(
    pinFor('blender', 'darwin', 'arm64').url,
    'https://download.blender.org/release/Blender5.3/blender-5.3.1-macos-arm64.dmg',
  )
  assert.equal(
    pinFor('blender', 'win32', 'x64').url,
    'https://download.blender.org/release/Blender5.3/blender-5.3.1-windows-x64.zip',
  )
  assert.equal(
    pinFor('blender', 'linux', 'x64').url,
    'https://download.blender.org/release/Blender5.3/blender-5.3.1-linux-x64.tar.xz',
  )
  assert.equal(pinFor('blender', 'darwin', 'x64'), null)
  assert.equal(pinFor('blender', 'linux', 'arm64'), null)

  const pins = [
    ['node', 'darwin', 'arm64'], ['node', 'darwin', 'x64'], ['node', 'linux', 'x64'], ['node', 'linux', 'arm64'],
    ['node', 'win32', 'x64'], ['node', 'win32', 'arm64'],
    ['uv', 'darwin', 'arm64'], ['uv', 'darwin', 'x64'], ['uv', 'linux', 'x64'], ['uv', 'linux', 'arm64'],
    ['uv', 'win32', 'x64'], ['uv', 'win32', 'arm64'],
    ['blender', 'darwin', 'arm64'], ['blender', 'linux', 'x64'], ['blender', 'win32', 'x64'], ['blender', 'win32', 'arm64'],
  ]
  for (const [tool, platform, arch] of pins) {
    const pin = pinFor(tool, platform, arch)
    assert.ok(pin, `${tool} ${platform}-${arch} should be pinned`)
    assert.match(pin.url, /^https:\/\//)
    assert.match(pin.sha256, /^[a-f0-9]{64}$/)
  }
})

test('version parsing handles node, uv and Blender outputs', () => {
  assert.deepEqual(parseNodeVersion('v26.13.1'), { version: '26.13.1', major: 26, minor: 13, patch: 1 })
  assert.equal(parseNodeVersion('garbage'), null)
  assert.deepEqual(parseUvVersion('uv 0.14.0 (a1b2c3 2026-12-01)'), { version: '0.14.0', major: 0, minor: 14, patch: 0 })
  assert.equal(parseUvVersion('nope'), null)
  assert.deepEqual(parseBlenderVersion('Blender 5.3.1\n\tbuild date: 2026-12-08\n'), {
    version: '5.3.1',
    major: 5,
    minor: 3,
    patch: 1,
  })
  assert.equal(parseBlenderVersion('nope'), null)
  assert.equal(parseToolVersion('node', 'v26.13.1').version, '26.13.1')
  assert.equal(parseToolVersion('uv', 'uv 0.14.0').version, '0.14.0')
  assert.equal(parseToolVersion('blender', 'Blender 5.3.1').version, '5.3.1')
})

test('tool pin match and reuse decisions follow the pins', () => {
  assert.equal(toolMatchesPin('node', 'v26.13.1'), true)
  assert.equal(toolMatchesPin('node', 'v26.15.1'), true)
  assert.equal(toolMatchesPin('node', 'v27.0.0'), true)
  assert.equal(toolMatchesPin('node', 'v25.9.9'), false)

  assert.equal(toolMatchesPin('uv', 'uv 0.14.0 (hash)'), true)
  assert.equal(toolMatchesPin('uv', 'uv 0.13.9 (hash)'), false)

  assert.equal(toolMatchesPin('blender', 'Blender 5.3.1\nbuild'), true)
  assert.equal(toolMatchesPin('blender', 'Blender 5.3.0\nbuild'), false)
  assert.equal(toolMatchesPin('blender', 'Blender 5.2.1\nbuild'), false)

  assert.deepEqual(toolReuseDecision('node', 'v26.13.1'), { reuse: true, reason: 'match', version: '26.13.1' })
  assert.deepEqual(toolReuseDecision('node', 'v25.9.9'), {
    reuse: false,
    reason: 'version-mismatch',
    version: '25.9.9',
  })
  assert.deepEqual(toolReuseDecision('uv', 'uv 0.14.0'), { reuse: true, reason: 'match', version: '0.14.0' })
  assert.deepEqual(toolReuseDecision('uv', 'uv 0.13.9'), {
    reuse: false,
    reason: 'version-mismatch',
    version: '0.13.9',
  })
  assert.deepEqual(toolReuseDecision('blender', 'Blender 5.3.1'), { reuse: true, reason: 'match', version: '5.3.1' })
  assert.deepEqual(toolReuseDecision('blender', null), { reuse: false, reason: 'missing', version: null })
  assert.deepEqual(toolReuseDecision('blender', 'not a version'), {
    reuse: false,
    reason: 'unparseable',
    version: null,
  })
})
