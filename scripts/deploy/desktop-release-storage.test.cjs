const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveDesktopReleaseStorage, stageR2DesktopRelease } = require('./desktop-release-storage.cjs');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-release-storage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'App-1.2.3.dmg'), 'disk');
  fs.writeFileSync(path.join(dir, 'App-1.2.3.zip'), 'archive');
  fs.writeFileSync(path.join(dir, 'latest-mac.yml'), 'version: 1.2.3\npath: App-1.2.3.zip\n');
  return dir;
}
test('storage defaults to GitHub and rejects unknown providers', () => {
  assert.equal(resolveDesktopReleaseStorage({}), 'github');
  assert.equal(resolveDesktopReleaseStorage({ AGLIT_DESKTOP_RELEASE_STORAGE: 'r2' }), 'r2');
  assert.throws(() => resolveDesktopReleaseStorage({ AGLIT_DESKTOP_RELEASE_STORAGE: 'typo' }));
});
test('R2 stages bounded parts and changes download pointers only on publish', async t => {
  const writes = new Map();
  const release = await stageR2DesktopRelease({ releaseDir: fixture(t), version: '1.2.3', platform: 'darwin', chunkSize: 3, putObject: async (k,b) => writes.set(k,b) });
  assert.equal(writes.size, 5);
  assert.ok([...writes.keys()].every(k => k.includes('/uploads/')));
  await release.publish();
  const metadata = JSON.parse(writes.get('desktop/releases/mac/latest.json'));
  assert.equal(metadata.assetName, 'App-1.2.3.dmg');
  assert.equal(metadata.managedUpdateAsset.name, 'App-1.2.3.zip');
  const manifest = JSON.parse(writes.get('desktop/releases/mac/assets/App-1.2.3.zip.parts/manifest.json'));
  assert.equal(Buffer.concat(manifest.partKeys.map(k => writes.get(k))).toString(), 'archive');
});
test('failed upload leaves existing release pointers untouched', async t => {
  const writes = [];
  await assert.rejects(stageR2DesktopRelease({ releaseDir: fixture(t), version: '1.2.3', platform: 'darwin', chunkSize: 3, putObject: async k => { writes.push(k); throw Error('offline'); } }), /offline/);
  assert.ok(writes.every(k => k.includes('/uploads/')));
});
test('bad manifest fails before any remote writes', async t => {
  const dir=fixture(t); fs.writeFileSync(path.join(dir,'latest-mac.yml'),'version: 9.0.0');
  let writes=0;
  await assert.rejects(stageR2DesktopRelease({releaseDir:dir,version:'1.2.3',platform:'darwin',putObject:async()=>writes++}),/does not match/);
  assert.equal(writes,0);
});
