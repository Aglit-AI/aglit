const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const realRequire = createRequire(path.join(__dirname, 'updates.cjs'));
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const staging = require('../../desktop-app/shared/desktop-environment.cjs').descriptor('staging');
function fixture(t, environment = 'staging') {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-local-build-')));
  t.after(() => fs.rmSync(home, {recursive:true, force:true}));
  const id = '11111111-2222-3333-4444-555555555555';
  const capsule = path.join(home, '.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app', id);
  const directory = path.join(home, 'artifacts');
  fs.mkdirSync(capsule, {recursive:true, mode:0o700}); fs.mkdirSync(directory);
  const metadata = environment === 'staging' ? staging : undefined;
  const archive = path.join(directory, (metadata ? 'Aglit.staging' : 'Aglit.AI') + '-5.0.123-mac-arm64.zip');
  const bytes = Buffer.from('original signed-build archive fixture'); fs.writeFileSync(archive, bytes);
  const built = {source:'a'.repeat(40), version:'5.0.123', platform:'mac', directory, windowsSigningPolicy:'signed',
    ...(metadata ? {aglitDesktopEnvironment:metadata} : {}), assets:[{name:path.basename(archive), size:bytes.length, sha256:hash(bytes)}]};
  const operation = {kind:'aglit-native-package-build-operation-v1', id, packageName:'desktop-app', platform:'mac', state:'built', source:built.source, plannedOutputs:{outputDirectory:directory}};
  const receipt = path.join(capsule, 'built-package-receipt.json');
  const save = () => {
    const text = JSON.stringify(built); operation.builtReceiptSha256 = hash(text);
    fs.writeFileSync(receipt, text, {mode:0o600}); fs.writeFileSync(path.join(capsule, 'operation.json'), JSON.stringify(operation), {mode:0o600});
  }; save();
  return {home, capsule, receipt, archive, bytes, built, operation, save};
}
function load(f, environment = 'staging') {
  const descriptor = environment === 'staging' ? staging : undefined;
  const scope = {current:()=>({name:environment, rootName:'installation', profileName:'profile', identity:descriptor}),
    assertDescriptor(value) { assert.deepEqual(value === undefined ? value : JSON.parse(JSON.stringify(value)), descriptor, 'runtime environment differs'); }};
  const cache = new Map();
  function loadFile(name) {
    if (cache.has(name)) return cache.get(name).exports;
    const mod = {exports:{}}; cache.set(name, mod);
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,name),'utf8'), {
      module:mod, exports:mod.exports, __dirname, Buffer, console, setTimeout, clearTimeout,
      process:{platform:'darwin', arch:'arm64', env:{}, getuid:()=>process.getuid()},
      require(name) {
        if (name === './environment.cjs') return scope;
        if (name === './mini-computer-installation.cjs') return {current:()=>null};
        if (name === './installation.cjs' || name === './updates.cjs') return loadFile(name.slice(2));
        if (name === 'node:os') return {...os, homedir:()=>f.home};
        return realRequire(name);
      },
    }, {filename:name}); return mod.exports;
  }
  return {updates:loadFile('updates.cjs'), installation:loadFile('installation.cjs')};
}
for (const environment of ['production','staging']) test('local signed ' + environment + ' build preserves exact source and environment', async t => {
  const f = fixture(t, environment), {updates} = load(f, environment), bundle = await updates.localBuildBundle(f.receipt);
  assert.equal(bundle.release.sourceCommit, f.built.source); assert.equal(bundle.release.version, f.built.version);
  assert.deepEqual(bundle.release.aglitDesktopEnvironment === undefined ? undefined : JSON.parse(JSON.stringify(bundle.release.aglitDesktopEnvironment)), f.built.aglitDesktopEnvironment);
  assert.equal(bundle.asset.sha512, crypto.createHash('sha512').update(f.bytes).digest('base64'));
});
test('local build rejects another environment, renamed archives and modified receipts', async t => {
  const f = fixture(t), {updates} = load(f, 'production');
  await assert.rejects(updates.localBuildBundle(f.receipt), /environment differs/);
  const scoped = load(f).updates;
  f.built.assets[0].name = 'Aglit.AI-5.0.123-mac-arm64.zip'; f.save();
  await assert.rejects(scoped.localBuildBundle(f.receipt), /Original signed archive receipt/);
  fs.appendFileSync(f.receipt, ' ');
  await assert.rejects(scoped.localBuildBundle(f.receipt), /Completed original signed build/);
});
test('local install rejects channel ambiguity before creating an installation', async t => {
  const f = fixture(t), {installation} = load(f);
  await assert.rejects(installation.install('staging', false, undefined, true, f.receipt), /without a channel/);
  assert.equal(fs.existsSync(installation.root), false);
});
test('local build archive checksum is enforced before extraction or execution', async t => {
  const f = fixture(t), {updates,installation} = load(f);
  f.built.assets[0].sha256 = 'b'.repeat(64); f.save();
  const bundle = await updates.localBuildBundle(f.receipt);
  await assert.rejects(installation.stageRuntime(bundle, path.join(f.home,'runtime')), /checksum differs/);
  assert.equal(fs.existsSync(path.join(f.home,'runtime')), false);
});
