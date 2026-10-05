const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'deploy.js'), 'utf8');
const requiredPaths = [
  'bin/screen-capture-helper',
  'bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper',
];
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const nativeRoot = app =>
  path.join(app, 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-native-manifest-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'Aglit AI.app');
  for (const relative of requiredPaths) {
    const file = path.join(nativeRoot(app), relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'original signed helper');
  }
  const buildInfo = path.join(nativeRoot(app), 'build-info.json');
  fs.writeFileSync(
    buildInfo,
    JSON.stringify({
      gitCommit: 'release-commit',
      fingerprint: 'release-fingerprint',
      files: [{ path: 'electron/main.js', sha256: 'unchanged', bytes: 5 }],
    })
  );
  return { root, app, buildInfo };
}

test('forced runtime packaging carries unchanged signed helpers and their exact hashes', t => {
  const { root, app } = fixture(t);
  const unpackedDir = path.join(root, 'delta');
  const infoPath = path.join(unpackedDir, 'dist-electron/desktop-app/build-info.json');
  fs.mkdirSync(path.dirname(infoPath), { recursive: true });
  fs.writeFileSync(infoPath, JSON.stringify({ files: [] }));
  const start = source.indexOf('    // A runtime candidate must be self-describing');
  const end = source.indexOf('    // Runtime-only rollout must update provider binaries', start);
  assert.ok(start > 0 && end > start);
  vm.runInNewContext(source.slice(start, end), {
    fs,
    path,
    unpackedDir,
    forceRebuild: true,
    changedFiles: ['packages/desktop-app/src/App.tsx'],
    shouldRunManagedDesktopTarget: () => false,
    tryReuseManagedMacBundle: () => ({ appPath: app }),
    hasStableManagedMacTccSignature: () => true,
    computeFileSha256: sha256,
    log: () => {},
  });
  const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
  for (const relative of requiredPaths) {
    const copied = path.join(unpackedDir, 'dist-electron/desktop-app', relative);
    assert.equal(fs.readFileSync(copied, 'utf8'), 'original signed helper');
    assert.equal(info.files.find(entry => entry.path === relative).sha256, sha256(copied));
  }
});

test('signing binds changed nested helper bytes before resealing and verification', t => {
  const { app, buildInfo } = fixture(t);
  const commands = [];
  const start = source.indexOf('function signManagedMacBundleForTcc(');
  const end = source.indexOf('function ensureManagedMacPayloadSignedForTcc(', start);
  const context = {
    fs,
    path,
    process: { platform: 'darwin', env: {} },
    DESKTOP_APP_DIR: '/fixture',
    computeFileSha256: sha256,
    quote: value => JSON.stringify(value),
    verifyManagedBundleIsolation: () => {},
    removeForbiddenManagedMacExecutableDirEntries: () => {},
    assertNoForbiddenManagedMacExecutableDirEntries: () => {},
    hasStableManagedMacTccSignature: () => false,
    prepareManagedMacSigningKeychain: () => null,
    resolveManagedMacSigningIdentity: () => 'Developer ID',
    ensureManagedMacCodeSignCanUsePrivateKey: () => {},
    log: () => {},
    warn: () => {},
    readManagedMacBundleSignature: () => 'TeamIdentifier=8DVJD3J343',
    run: command => {
      commands.push(command);
      if (command.startsWith('codesign --force --deep')) {
        for (const relative of requiredPaths)
          fs.writeFileSync(path.join(nativeRoot(app), relative), 'new signed bytes');
      }
      if (command.startsWith('codesign --force') && !command.includes('--deep')) {
        const info = JSON.parse(fs.readFileSync(buildInfo, 'utf8'));
        for (const relative of requiredPaths) {
          const entry = info.files.find(item => item.path === relative);
          assert.equal(entry?.sha256, sha256(path.join(nativeRoot(app), relative)));
        }
      }
    },
  };
  vm.runInNewContext(source.slice(start, end) + '\nresult = signManagedMacBundleForTcc(app);', {
    ...context,
    app,
  });
  const signs = commands.filter(command => command.startsWith('codesign --force'));
  assert.equal(signs.length, 2);
  assert.ok(signs[0].includes('--deep'));
  assert.ok(!signs[1].includes('--deep'));
  assert.ok(
    commands.indexOf(signs[1]) <
      commands.findIndex(command => command.startsWith('codesign --verify'))
  );
  const info = JSON.parse(fs.readFileSync(buildInfo, 'utf8'));
  assert.equal(info.gitCommit, 'release-commit');
  assert.equal(info.fingerprint, 'release-fingerprint');
  assert.deepEqual(
    info.files.find(entry => entry.path === 'electron/main.js'),
    { path: 'electron/main.js', sha256: 'unchanged', bytes: 5 }
  );
});
