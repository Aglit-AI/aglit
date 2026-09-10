const assert = require('node:assert/strict');
const test = require('node:test');

const { buildTunneldLaunchDaemonPlist } = require('./install-host-ios-device-bridge');

test('remote staging includes every local bridge dependency and native build input', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { requiredRuntimeSources } = require('./install-host-ios-device-bridge');
  const sources = new Set(requiredRuntimeSources());
  for (const source of sources) {
    assert.ok(fs.statSync(source).isFile(), `Missing runtime source: ${source}`);
    if (!source.endsWith('.js')) continue;
    const content = fs.readFileSync(source, 'utf8');
    for (const match of content.matchAll(/require\(['"](\.\/[^'"]+)['"]\)/g)) {
      const dependency = require.resolve(path.resolve(path.dirname(source), match[1]));
      assert.ok(sources.has(dependency), `Remote staging omits ${dependency}`);
    }
  }
  assert.ok([...sources].some(source => source.endsWith('iphone-video-capture.swift')));
  assert.ok([...sources].some(source => source.endsWith('iphone-video-launcher.swift')));
  assert.ok([...sources].some(source => source.endsWith('iphone-video-capture-info.plist')));
});

test('builds a persistent root launch daemon for the loopback iOS tunnel', () => {
  const plist = buildTunneldLaunchDaemonPlist({
    label: 'ai.aglit.ios-tunneld',
    host: '127.0.0.1',
    port: '49151',
    protocol: 'tcp',
    executable: '/opt/aglit-ios-tools/venv/bin/pymobiledevice3',
    pathValue: '/opt/aglit-ios-tools/venv/bin:/usr/bin:/bin',
  });

  assert.match(plist, /<string>ai\.aglit\.ios-tunneld<\/string>/);
  assert.match(plist, /<string>\/opt\/aglit-ios-tools\/venv\/bin\/pymobiledevice3<\/string>/);
  assert.match(plist, /<string>127\.0\.0\.1<\/string>/);
  assert.match(plist, /<string>49151<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.doesNotMatch(plist, /daemonize/);
});

test('escapes launch daemon values before writing XML', () => {
  const plist = buildTunneldLaunchDaemonPlist({
    label: 'ai.aglit.ios-tunneld',
    host: 'host&name',
  });

  assert.match(plist, /<string>host&amp;name<\/string>/);
});

test('runtime-only updates require the installed native adapter contract to match', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { assertCompatiblePreservedVideoRuntime } = require('./install-host-ios-device-bridge');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-video-compat-'));
  try {
    const adapter = path.join(directory, 'iphone-video-source.js');
    const candidate = path.join(directory, 'candidate.js');
    const capture = path.join(directory, 'iphone-video-capture');
    fs.writeFileSync(capture, 'existing signed native bytes', { mode: 0o755 });
    fs.writeFileSync(adapter, '// old explanation\nmodule.exports = { protocol: 1 };\n');
    fs.writeFileSync(candidate, '// revised explanation\nmodule.exports = { protocol: 1 };\n');
    assert.doesNotThrow(() => assertCompatiblePreservedVideoRuntime(directory, candidate));
    assert.equal(fs.readFileSync(capture, 'utf8'), 'existing signed native bytes');
    fs.writeFileSync(candidate, 'module.exports = { protocol: 2 };\n');
    assert.throws(
      () => assertCompatiblePreservedVideoRuntime(directory, candidate),
      /full signed capture installation/
    );
    fs.unlinkSync(capture);
    assert.throws(() => assertCompatiblePreservedVideoRuntime(directory, adapter), /ENOENT/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
