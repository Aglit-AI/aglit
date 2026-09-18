const assert = require('node:assert/strict');
const test = require('node:test');

const {
  buildTunneldLaunchDaemonPlist,
  parseCaptureBindings,
  installVideoCandidate,
} = require('./install-host-ios-device-bridge');

test('signed host mappings reject missing, invalid and ambiguous identities', () => {
  const udid = '00000000-0000000000000000';
  assert.deepEqual(parseCaptureBindings(JSON.stringify({ [udid]: 'capture-uid' })), {
    [udid]: 'capture-uid',
  });
  assert.equal(parseCaptureBindings(''), null);
  for (const map of [
    {},
    [],
    null,
    { wrong: 'capture' },
    { [udid]: '' },
    { [udid]: 'capture', [udid.replaceAll('-', '').toLowerCase()]: 'other' },
    { [udid]: 'capture', '00000000-0000000000000000': 'capture' },
  ]) {
    assert.throws(() => parseCaptureBindings(JSON.stringify(map)));
  }
});

test('additive capture publication preserves serving files and refuses replacement or races', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-additive-video-'));
  const candidate = path.join(root, 'candidate');
  const destination = path.join(root, 'serving');
  fs.mkdirSync(candidate);
  fs.mkdirSync(destination);
  fs.mkdirSync(path.join(candidate, 'Aglit iPhone Video.app'));
  fs.writeFileSync(path.join(candidate, 'iphone-video-capture'), 'candidate', { mode: 0o755 });
  fs.copyFileSync(
    path.join(__dirname, 'iphone-video-source.js'),
    path.join(destination, 'iphone-video-source.js')
  );
  fs.writeFileSync(path.join(destination, 'bridge-sentinel'), 'serving');
  const target = path.join(destination, 'iphone-video-capture');
  try {
    assert.throws(
      () =>
        installVideoCandidate(candidate, destination, () => {
          throw new Error('signature rejected');
        }),
      /signature rejected/
    );
    assert.equal(fs.existsSync(target), false);
    assert.equal(
      fs.readdirSync(destination).filter(name => name.startsWith('.signed-video-')).length,
      0
    );
    assert.throws(
      () =>
        installVideoCandidate(candidate, destination, () => {
          fs.symlinkSync('/missing-existing-helper', target);
        }),
      /EEXIST/
    );
    assert.equal(fs.readlinkSync(target), '/missing-existing-helper');
    assert.throws(
      () =>
        installVideoCandidate(candidate, destination, () => {
          assert.fail('must not verify or replace an existing helper');
        }),
      /must be preserved/
    );
    fs.unlinkSync(target);
    let verified = false;
    installVideoCandidate(candidate, destination, stage => {
      assert.equal(fs.readFileSync(path.join(stage, 'iphone-video-capture'), 'utf8'), 'candidate');
      assert.equal(fs.existsSync(target), false);
      verified = true;
    });
    assert.ok(verified);
    assert.equal(fs.readFileSync(target, 'utf8'), 'candidate');
    assert.equal(fs.readFileSync(path.join(destination, 'bridge-sentinel'), 'utf8'), 'serving');
    assert.ok(fs.realpathSync(target).startsWith(fs.realpathSync(destination) + path.sep));
    assert.throws(() => installVideoCandidate(candidate, destination), /must be preserved/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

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

test(
  'invalid explicit signing keychains fail before creating candidate output',
  { skip: process.platform !== 'darwin' },
  () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const { spawnSync } = require('node:child_process');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-signing-preflight-'));
    try {
      for (const keychain of [
        'relative.keychain-db',
        path.join(directory, 'missing.keychain-db'),
      ]) {
        const output = path.join(directory, 'candidate');
        const result = spawnSync(
          process.execPath,
          [
            path.join(__dirname, 'install-host-ios-device-bridge.js'),
            '--build-video-only',
            output,
            '--capture-signing-identity',
            'test-identity',
            '--capture-signing-keychain',
            keychain,
          ],
          { encoding: 'utf8' }
        );
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /capture-signing-keychain|missing\.keychain-db/);
        assert.equal(fs.existsSync(output), false);
      }
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
);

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

test('full signed native upgrade verifies contract and team before replacing either artifact', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { installSignedVideoRuntime } = require('./install-host-ios-device-bridge');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'signed-video-upgrade-'));
  const candidate = path.join(root, 'candidate');
  const serving = path.join(root, 'serving');
  for (const [dir, content] of [
    [candidate, 'new'],
    [serving, 'old'],
  ]) {
    fs.mkdirSync(path.join(dir, 'Aglit iPhone Video.app'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'iphone-video-capture'), content);
    fs.writeFileSync(path.join(dir, 'Aglit iPhone Video.app', 'sentinel'), content);
  }
  const oldPair = () => {
    assert.equal(fs.readFileSync(path.join(serving, 'iphone-video-capture'), 'utf8'), 'old');
    assert.equal(
      fs.readFileSync(path.join(serving, 'Aglit iPhone Video.app', 'sentinel'), 'utf8'),
      'old'
    );
  };
  try {
    assert.throws(
      () =>
        installSignedVideoRuntime(
          candidate,
          serving,
          dir => (dir === serving ? 'TEAM' : 'OTHER'),
          () => {}
        ),
      /changes signing team/
    );
    oldPair();
    assert.throws(
      () =>
        installSignedVideoRuntime(
          candidate,
          serving,
          () => 'TEAM',
          () => {
            throw new Error('contract mismatch');
          }
        ),
      /contract mismatch/
    );
    oldPair();
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (
        path.basename(from) === 'Aglit iPhone Video.app' &&
        to === path.join(serving, 'Aglit iPhone Video.app')
      ) {
        throw new Error('promotion failure');
      }
      return rename(from, to);
    };
    try {
      assert.throws(
        () =>
          installSignedVideoRuntime(
            candidate,
            serving,
            () => 'TEAM',
            () => {}
          ),
        /promotion failure/
      );
    } finally {
      fs.renameSync = rename;
    }
    oldPair();
    installSignedVideoRuntime(
      candidate,
      serving,
      () => 'TEAM',
      () => oldPair()
    );
    assert.equal(fs.readFileSync(path.join(serving, 'iphone-video-capture'), 'utf8'), 'new');
    assert.equal(
      fs.readFileSync(path.join(serving, 'Aglit iPhone Video.app', 'sentinel'), 'utf8'),
      'new'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('signed build contract rejects adapter, binding, or launcher changes', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const {
    videoBuildContract,
    assertVideoBuildContract,
  } = require('./install-host-ios-device-bridge');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-contract-'));
  fs.writeFileSync(path.join(root, 'iphone-video-capture'), 'signed launcher');
  const valid = {
    ...videoBuildContract(),
    launcherSha256: crypto.createHash('sha256').update('signed launcher').digest('hex'),
  };
  try {
    assert.doesNotThrow(() => assertVideoBuildContract(valid, root));
    const changed = structuredClone(valid);
    changed.sources['iphone-video-source.js'] = 'different';
    assert.throws(() => assertVideoBuildContract(changed, root), /differs/);
    assert.throws(
      () => assertVideoBuildContract({ ...valid, bindings: { device: 'other' } }, root),
      /differs/
    );
    fs.writeFileSync(path.join(root, 'iphone-video-capture'), 'tampered launcher');
    assert.throws(() => assertVideoBuildContract(valid, root), /differs/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
