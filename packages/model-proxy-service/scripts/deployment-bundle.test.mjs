import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, cpSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { copySharedNativeRuntime, writeBuildManifest, verifyBuildManifest } from './deployment-bundle.mjs';

test('shared pool policies ship with the existing proxy and are covered by its byte manifest', () => {
  const root = mkdtempSync(join(process.env.AGLIT_TEST_OUTPUT_ROOT ?? tmpdir(), 'model-policy-'));
  const source = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const write = (name, content) => { mkdirSync(dirname(join(root,name)), { recursive: true }); writeFileSync(join(root,name),content); };
  try {
    write('packages/model-proxy-service/dist/src/server.js', 'export {};\n');
    write('packages/host-setup-shared/dist/native/test.cjs', 'module.exports = {};\n');
    write('packages/host-setup-shared/dist/contracts/test.cjs', 'module.exports = {};\n');
    write('packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs', 'module.exports = {};\n');
    write('packages/host-setup-shared/src/contracts/oauth-proxy-release.d.cts', 'export {};\n');
    write('packages/host-setup-shared/package.json', '{"name":"@aglit-ai/host-setup-shared","version":"1.0.0","exports":{}}');
    for (const file of ['package.json','provider/account-pool.cjs','provider/account-pool.d.cts','provider/response-tools.cjs','provider/response-tools.d.cts']) {
      const target = join(root,'packages/runtime-api',file); mkdirSync(dirname(target), { recursive: true }); cpSync(join(source,'packages/runtime-api',file),target);
    }
    writeBuildManifest(root,'fixture-revision');
    const manifest = verifyBuildManifest(root,'fixture-revision');
    assert.ok(manifest.files['runtime-policy/provider/account-pool.cjs']);
    assert.ok(manifest.files['runtime-policy/package.json']);
    const bundle = join(root,'bundle'); copySharedNativeRuntime(root,bundle);
    const modules = join(bundle,'node_modules/@aglit-ai'); mkdirSync(modules, { recursive: true });
    symlinkSync(join(bundle,'dependencies/runtime-api'),join(modules,'runtime-api'),'junction');
    const require = createRequire(join(bundle,'app.cjs'));
    assert.equal(require('@aglit-ai/runtime-api/provider/account-pool').accountAffinity({prompt_cache_key:'test'}),'prompt:test');
    assert.equal(require('@aglit-ai/runtime-api/provider/response-tools').objectToolParameters({properties:{}}).type,'object');
    const file = join(root,'packages/runtime-api/provider/account-pool.cjs');
    writeFileSync(file, readFileSync(file,'utf8') + '\n// changed\n');
    assert.throws(() => verifyBuildManifest(root,'fixture-revision'), /differs/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
