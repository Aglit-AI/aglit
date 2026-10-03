'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { hasReleaseArtifacts } = require('./release-artifact-retention.cjs');
// Exercise the actual pruning functions without loading deployment dependencies
// or starting any deploy entry point. All filesystem mutations are temp fixtures.
const source = fs.readFileSync(path.join(__dirname, '../../packages/desktop-app/scripts/deploy.js'), 'utf8');
const context = vm.createContext({ fs, path, process, hasReleaseArtifacts,
  COMMITTED_SOURCE_CACHE_ENTRIES_TO_KEEP: 1, log() {},
  isPositiveInteger: value => Number.isInteger(value) && value > 0,
  processExists: pid => pid === process.pid,
});
vm.runInContext(source.slice(source.indexOf('function readCommittedSourceManifest('),
  source.indexOf('function findLatestCompletedCommittedSourceCommit(')) +
  source.slice(source.indexOf('function isCommittedSourceCacheInUse('),
    source.indexOf('// Mac capture and retention helpers')), context);
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-prune-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function stage(root, name, artifact) {
  const target = path.join(root, name);
  const output = path.join(target, 'source/packages/mobile-app/ios/build/export');
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(target, 'source.tar'), 'source tar');
  if (artifact) {
    if (artifact.endsWith('.xcarchive')) fs.mkdirSync(path.join(output, artifact));
    else fs.writeFileSync(path.join(output, artifact), 'partial or signed bytes');
  }
  return target;
}
for (const mode of ['normal', 'disk pressure']) {
  test(`${mode} pruning retains IPA, partial archives and reserved failed exports, but removes ordinary caches`, t => {
    const root = fixture(t);
    const protectedStages = ['AglitAI.ipa', 'AglitAI.xcarchive', '.aglit-release-output.json'].map((artifact, i) => stage(root, `cache-signed-${i}`, artifact));
    const unused = stage(root, 'cache-unused');
    const detached = path.join(protectedStages[0], '.source-prune-interrupted');
    fs.mkdirSync(detached);
    fs.writeFileSync(path.join(detached, 'retained.ipa'), 'signed');
    if (mode === 'normal') context.pruneCommittedSourcePayloads(root, 'current');
    else assert.equal(context.pruneCommittedSourceCacheForDiskPressure(root, 0).retainedArtifacts, 3);
    for (const target of protectedStages) {
      assert.ok(fs.existsSync(path.join(target, 'source')));
      assert.ok(fs.existsSync(path.join(target, 'source.tar')));
      assert.equal(fs.existsSync(`${target}.lock`), false);
    }
    assert.ok(fs.existsSync(detached));
    assert.equal(fs.existsSync(path.join(unused, 'source')), false);
  });
  test(`${mode} respects a live lease and allows explicit cleanup after preservation`, t => {
    const root = fixture(t);
    const target = stage(root, 'cache-leased', 'AglitAI.ipa');
    const output = path.join(target, 'source/packages/mobile-app/ios/build/export/AglitAI.ipa');
    fs.mkdirSync(`${target}.lock`);
    fs.writeFileSync(path.join(`${target}.lock`, 'owner.json'), JSON.stringify({ pid: process.pid }));
    const prune = () => mode === 'normal' ? context.pruneCommittedSourcePayloads(root, 'current') : context.pruneCommittedSourceCacheForDiskPressure(root, 0);
    prune();
    assert.ok(fs.existsSync(output));
    const preserved = path.join(root, 'preserved.ipa');
    fs.copyFileSync(output, preserved);
    assert.deepEqual(fs.readFileSync(preserved), fs.readFileSync(output));
    fs.unlinkSync(output); // Explicit owner cleanup after verification, never automatic.
    prune();
    assert.ok(fs.existsSync(path.join(target, 'source')), 'lease still protects ordinary cache');
    fs.rmSync(`${target}.lock`, { recursive: true });
    prune();
    assert.equal(fs.existsSync(path.join(target, 'source')), false);
    assert.ok(fs.existsSync(preserved));
  });
}
test('artifact discovery is bounded, protects uncertain trees, and does not follow external symlinks', t => {
  const root = fixture(t);
  const external = stage(root, 'external', 'AglitAI.ipa');
  const cache = stage(root, 'cache-empty');
  fs.symlinkSync(external, path.join(cache, 'linked-output'));
  assert.equal(hasReleaseArtifacts(cache), false);
  assert.equal(hasReleaseArtifacts(cache, { maxEntries: 1 }), true);
  context.pruneCommittedSourceCacheForDiskPressure(root, 0);
  assert.ok(fs.existsSync(path.join(external, 'source/packages/mobile-app/ios/build/export/AglitAI.ipa')));
  const broken = path.join(cache, 'dangling');
  fs.symlinkSync(path.join(root, 'missing'), broken);
  assert.equal(hasReleaseArtifacts(cache), false);
});
