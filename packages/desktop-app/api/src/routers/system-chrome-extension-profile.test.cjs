const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { transformSync } = require('esbuild');

test('prepared unpacked bundles inherit the exact backend native-host profile', () => {
  const source = fs.readFileSync(path.join(__dirname, 'system-router.ts'), 'utf8');
  const start = source.indexOf('const ensureChromeExtensionBundle =');
  const end = source.indexOf('\nconst deployChromeExtensionBundleToDownloads', start);
  const code = transformSync(`${source.slice(start, end)}\nensureChromeExtensionBundle;`,
    { loader: 'ts', format: 'cjs' }).code;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-extension-profile-'));
  try {
    const bundle = path.join(root, 'source');
    fs.mkdirSync(bundle);
    fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ version: '1.2.49' }));
    for (const [profile, userData] of [['prod', 'C:\\Users\\User\\AppData\\Roaming\\Aglit AI'], ['dev', '/Users/example/Library/Application Support/Aglit AI (Dev)']]) {
      const target = path.join(root, profile);
      const ensure = vm.runInNewContext(code, {
        fs, path, console,
        process: { env: { NODE_ENV: 'production', AGLIT_MANAGED_DEVICE: '1' } },
        getManagedChromeExtensionPaths: () => ({ metadata: path.join(root, 'absent-managed-metadata.json') }),
        prepareManagedChromeExtensionUnpacked: () => { throw new Error('No managed identity exists on this device'); },
        PathManager: { getUserDataPath: () => userData },
        CHROME_EXTENSION_TARGET_PATH: target,
        resolveChromeExtensionPath: () => bundle,
        readExtensionVersion: directory => {
          try { return JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8')).version; }
          catch { return null; }
        },
        computeExtensionBundleSignature: () => 'source-signature',
      });
      assert.equal(ensure().success, true);
      const config = vm.createContext({});
      vm.runInContext(fs.readFileSync(path.join(target, 'native-host-profile.js'), 'utf8'), config);
      assert.equal(config.AGLIT_NATIVE_HOST_PROFILE, profile);
      assert.equal(ensure().updated, false, 'an unchanged explicit profile should not recopy the bundle');
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('managed metadata routes preparation through the same-key artifact helper without source-key fallback', () => {
  const source = fs.readFileSync(path.join(__dirname, 'system-router.ts'), 'utf8');
  const start = source.indexOf('const ensureChromeExtensionBundle =');
  const end = source.indexOf('\nconst deployChromeExtensionBundleToDownloads', start);
  const code = transformSync(`${source.slice(start, end)}\nensureChromeExtensionBundle;`, { loader: 'ts', format: 'cjs' }).code;
  let calls = 0;
  const ensure = vm.runInNewContext(code, {
    fs: { existsSync: p => p === '/managed/metadata.json' }, path,
    console: { warn() {} }, process: { env: { AGLIT_MANAGED_DEVICE: '1' } },
    resolveChromeExtensionPath: () => '/generation/chrome-extension',
    PathManager: { getUserDataPath: () => '/managed' },
    getManagedChromeExtensionPaths: () => ({ metadata: '/managed/metadata.json' }),
    prepareManagedChromeExtensionUnpacked: options => {
      calls++;
      assert.equal(options.sourceDirectory, '/generation/chrome-extension');
      assert.equal(options.userDataPath, '/managed');
      throw new Error('Managed source/key mismatch');
    },
  });
  assert.equal(ensure().success, false);
  assert.equal(calls, 1);
});
