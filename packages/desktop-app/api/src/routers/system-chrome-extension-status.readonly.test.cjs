const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { transformSync } = require('esbuild');

test('production Chrome status never replaces a prepared extension bundle', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'system-router.ts'), 'utf8');
  const start = source.indexOf('const chromeExtensionStatusHandler =');
  const end = source.indexOf('\n  baseRouter.registerRoute({', start);
  assert.ok(start >= 0 && end > start);
  const handler = transformSync(`${source.slice(start, end)}\nchromeExtensionStatusHandler;`,
    { loader: 'ts', format: 'cjs' }).code;
  let writes = 0;
  const run = vm.runInNewContext(handler, {
    process: { platform: 'win32', env: { NODE_ENV: 'production' } },
    fs: { existsSync: () => false },
    CHROME_EXTENSION_TARGET_PATH: '/prepared/candidate-extension',
    PathManager: { getUserDataPath: () => '/runtime' },
    getPreparedChromeExtensionPath: () => '/prepared/candidate-extension',
    ChromeExtensionService: class {},
    container: { resolve: () => ({ isChromeInstalled: async () => false }) },
    ensureChromeExtensionBundle: () => { writes++; },
  });
  let result;
  await run({}, { json: value => { result = value; } });
  assert.equal(result.chromeInstalled, false);
  assert.equal(writes, 0, 'GET status must not copy the active runtime over a staged bundle');
});
