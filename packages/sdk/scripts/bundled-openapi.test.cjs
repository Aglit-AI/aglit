const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('installed SDK loads its canonical schemas without a types workspace', () => {
  const source = path.resolve(__dirname, '..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-installed-sdk-'));
  try {
    const installed = path.join(root, 'node_modules/@aglit-ai/sdk');
    fs.mkdirSync(installed, { recursive: true });
    fs.copyFileSync(path.join(source, 'package.json'), path.join(installed, 'package.json'));
    fs.cpSync(path.join(source, 'dist'), path.join(installed, 'dist'), { recursive: true });
    fs.symlinkSync(path.dirname(require.resolve('undici/package.json', { paths: [source] })),
      path.join(root, 'node_modules/undici'), process.platform === 'win32' ? 'junction' : 'dir');
    const result = JSON.parse(execFileSync(process.execPath, ['-e', `
      const sdk = require('@aglit-ai/sdk');
      let hasTypes = false;
      try { require.resolve('@aglit-ai/types/package.json'); hasTypes = true; } catch {}
      console.log(JSON.stringify({
        hasTypes, marker: sdk.LOCAL_SDK_HTTP_PINNED_CONFIG_VERSION,
        paths: [sdk.DESKTOP_API_OPENAPI_PATH, sdk.TOOLS_API_OPENAPI_PATH]
      }));
    `], { cwd: root, env: { ...process.env, NODE_PATH: '' }, encoding: 'utf8', timeout: 15000 }));
    assert.equal(result.hasTypes, false);
    assert.equal(result.marker, 1);
    for (const schema of result.paths) {
      assert.equal(path.dirname(schema), fs.realpathSync(path.join(installed, 'dist/schema')));
      assert.deepEqual(fs.readFileSync(schema),
        fs.readFileSync(path.resolve(source, '../types/schema', path.basename(schema))));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
