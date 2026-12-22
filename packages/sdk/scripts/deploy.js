#!/usr/bin/env node
'use strict';
// Publish a directory: npm tarball arguments leak private _from metadata.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {request: requestRegistry} = require('../../../scripts/deploy/npm-runtime-readiness.cjs');
const {retainAcceptedPublication} = require('../../../scripts/deploy/npm-publication-pending.cjs');
const root = path.resolve(__dirname, '..');
const registry = 'https://registry.npmjs.org/';
const uploadTag = 'sdk-upload';
const registryRetryIntervalMs = 15_000;
const registryReadbackBudgetMs = 15 * 60_000;
function need(value, message) { if (!value) throw Error(message); }
function npm(args, options) {
  return require('../../../scripts/deploy/npm-publishing-client.cjs').run(root, args, options);
}
function copy(source, destination) {
  const info = fs.lstatSync(source);
  need(!info.isSymbolicLink(), 'SDK release input must not be a link');
  if (info.isDirectory()) {
    if (fs.existsSync(destination)) need(fs.lstatSync(destination).isDirectory() && !fs.lstatSync(destination).isSymbolicLink(), 'SDK staging directory changed');
    else fs.mkdirSync(destination, {mode: 0o700});
    for (const name of fs.readdirSync(source)) {
      if (path.resolve(source) === path.join(root, 'dist') && name === 'release-build.json') continue;
      need(!name.startsWith('.') && !name.endsWith('.map'), 'SDK release contains an unexpected generated file');
      copy(path.join(source, name), path.join(destination, name));
    }
  } else {
    need(info.isFile() && info.size <= 32 * 1024 ** 2 && /\.(?:js|ts|yaml|md)$|^(?:LICENSE|NOTICE)$/.test(path.basename(source)), 'Unexpected SDK release input');
    if (fs.existsSync(destination)) need(fs.lstatSync(destination).isFile() && !fs.lstatSync(destination).isSymbolicLink() && fs.readFileSync(source).equals(fs.readFileSync(destination)), 'SDK version already has different staged bytes; preserve it and allocate a new source version');
    else fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  }
}
function releaseVersion() {
  const declared = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const source = process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
  if (source === undefined) return declared;
  const head = spawnSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8', timeout: 15000});
  need(/^[a-f0-9]{40}$/.test(source) && head.status === 0 && head.stdout.trim() === source, 'SDK admitted publication source differs');
  return require('../../../scripts/deploy/package-release-version.cjs').packageVersion(path.resolve(root, '../..'), 'sdk', source, true);
}
function prepare(directory, {check = false} = {}) {
  const source = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  need(source.name === '@aglit-ai/sdk' && /^\d+\.\d+\.\d+$/.test(source.version), 'SDK release manifest required');
  source.version = releaseVersion();
  const receipt = JSON.parse(fs.readFileSync(path.join(root, 'dist/release-build.json'), 'utf8'));
  need(receipt.kind === 'aglit-sdk-build-v1' && /^[a-f0-9]{40}$/.test(receipt.sourceCommit) && receipt.files && typeof receipt.files === 'object', 'SDK source-bound build receipt required');
  if (!check) {
    const revision = spawnSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8', timeout: 15000});
    need(revision.status === 0 && revision.stdout.trim() === receipt.sourceCommit && receipt.sourceDirty === false && receipt.obfuscated === true && receipt.cacheRestored !== true, 'SDK release requires its current clean production source build');
    const scope = ['packages/sdk', 'packages/types', 'packages/crypto', 'packages/public-api-client', 'scripts/sync', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', 'scripts/deploy/npm-publishing-client.cjs', 'scripts/deploy/npm-publication-pending.cjs', 'scripts/deploy/scan-npm-sdk.py', 'scripts/deploy/release-privacy-policy.cjs', 'scripts/deploy/scan-github-release.py'].map(name => '../../' + name);
    const changed = spawnSync('git', ['diff', 'HEAD', '--name-only', '--', ...scope], {cwd: root, encoding: 'utf8', timeout: 15000});
    const unknown = spawnSync('git', ['ls-files', '--others', '--exclude-standard', '--', ...scope], {cwd: root, encoding: 'utf8', timeout: 15000});
    need(changed.status === 0 && unknown.status === 0 && !changed.stdout.trim() && !unknown.stdout.trim(), 'SDK release source changed after its build');
  }
  const members = [];
  function inventory(directory) {
    for (const item of fs.readdirSync(directory, {withFileTypes: true})) {
      need(!item.isSymbolicLink(), 'SDK build contains an unexpected link');
      const file = path.join(directory, item.name);
      if (item.isDirectory()) inventory(file);
      else if (file !== path.join(root, 'dist/release-build.json')) members.push(path.relative(path.join(root, 'dist'), file).split(path.sep).join('/'));
    }
  }
  inventory(path.join(root, 'dist'));
  need(JSON.stringify(members.sort()) === JSON.stringify(Object.keys(receipt.files).sort()), 'SDK build inventory changed after compilation');
  for (const [name, hash] of Object.entries(receipt.files)) {
    need(!name.includes('\\') && !name.startsWith('/') && !name.split('/').some(part => part === '..' || part === '.') && /^[a-f0-9]{64}$/.test(hash), 'Invalid SDK build member');
    need(createHash('sha256').update(fs.readFileSync(path.join(root, 'dist', name))).digest('hex') === hash, 'SDK build output changed after compilation');
  }
  for (const name of ['dist/index.js', 'dist/index.d.ts', 'dist/browser.js', 'dist/browser.d.ts', 'dist/schema/api.openapi.yaml', 'dist/schema/tools-api.openapi.yaml']) {
    need(fs.statSync(path.join(root, name), {throwIfNoEntry: false})?.isFile(), 'SDK build output missing; run the production build first');
  }
  for (const name of ['index.d.ts', 'browser.d.ts']) {
    need(!fs.readFileSync(path.join(root, 'dist', name), 'utf8').includes('@aglit-ai/'), 'SDK declarations still depend on a private workspace');
  }
  for (const name of ['dist', 'README.md', 'LICENSE', 'NOTICE', 'browser.js', 'browser.d.ts', 'site-worker.js']) copy(path.join(root, name), path.join(directory, name));
  const manifest = Object.fromEntries(['name', 'version', 'description', 'license', 'main', 'types', 'type', 'engines', 'keywords', 'homepage', 'bugs', 'repository'].filter(key => source[key] !== undefined).map(key => [key, source[key]]));
  manifest.dependencies = Object.fromEntries(Object.entries(source.dependencies || {}).filter(([name]) => !name.startsWith('@aglit-ai/')));
  need(Object.values(manifest.dependencies).every(value => typeof value === 'string' && !/^(?:workspace:|file:|link:)/.test(value)), 'SDK release dependency must resolve from the public registry');
  manifest.files = ['dist', 'README.md', 'LICENSE', 'NOTICE', 'browser.js', 'browser.d.ts', 'site-worker.js'];
  manifest.publishConfig = {access: 'public'};
  const publicManifest = JSON.stringify(manifest, null, 2) + '\n', manifestFile = path.join(directory, 'package.json');
  if (fs.existsSync(manifestFile)) need(fs.readFileSync(manifestFile, 'utf8') === publicManifest, 'SDK staged manifest differs; allocate a new source version');
  else fs.writeFileSync(manifestFile, publicManifest, {flag: 'wx'});
  return manifest;
}
function inventory(directory) {
  const result = {};
  function visit(parent) {
    for (const item of fs.readdirSync(parent, {withFileTypes: true})) {
      const file = path.join(parent, item.name); need(!item.isSymbolicLink(), 'SDK staging link is unexpected');
      if (item.isDirectory()) visit(file);
      else { need(item.isFile(), 'SDK staging input is not regular'); result[path.relative(directory, file).split(path.sep).join('/')] = createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
    }
  }
  visit(directory); return result;
}
function inspect(artifact) {
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', [path.resolve(__dirname, '../../../scripts/deploy/scan-npm-sdk.py'), artifact], {
    input: JSON.stringify(require('../../../scripts/deploy/release-privacy-policy.cjs').readPolicy()), encoding: 'utf8', timeout: 120000, maxBuffer: 65536,
  });
  need(!result.error && result.status === 0, 'SDK complete artifact privacy inspection failed');
  return JSON.parse(result.stdout);
}
function isRegistryReadUnavailable(error) {
  // Body reads may fail after fetch has returned headers.
  return error.code === 'NPM_RUNTIME_REGISTRY_UNAVAILABLE' ||
    error.name === 'TimeoutError' ||
    (error instanceof TypeError && error.message === 'terminated');
}
async function readPublicPackage(manifest, integrity) {
  const response = await requestRegistry(registry + '@aglit-ai%2fsdk', {cache: 'no-store'});
  if (response.status === 404) return {};
  need(response.ok, 'SDK public registry readback unavailable');
  const value = await response.json(), version = value.versions?.[manifest.version];
  if (version) {
    need(version.dist?.integrity === integrity, 'SDK public version differs from the checked package; allocate a new source version');
    need(!version._from && !version._resolved, 'SDK public metadata contains a private source path');
    need(JSON.stringify(version.dependencies || {}) === JSON.stringify(manifest.dependencies), 'SDK public dependencies differ from the standalone package');
    need(version._npmUser?.name === 'aglit-ai-dev' && version._npmUser?.email === 'developers@aglit.ai', 'SDK company publisher identity required');
  }
  return {version, latest: value['dist-tags']?.latest, uploaded: value['dist-tags']?.[uploadTag]};
}
async function archiveAvailable(version, receipt) {
  if (!version) return false;
  const url = new URL(version.dist.tarball);
  need(url.origin === new URL(registry).origin && !url.username && !url.password && !url.search && !url.hash &&
    url.pathname === '/@aglit-ai/sdk/-/sdk-' + receipt.version + '.tgz', 'SDK public archive URL differs');
  const response = await requestRegistry(url, {cache: 'no-store'});
  if (response.status === 404) {
    await response.body?.cancel();
    return false;
  }
  need(response.ok && response.body, 'SDK public archive unavailable');
  const size = fs.statSync(receipt.artifact).size, hash = createHash('sha512');
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    need(bytes <= size, 'SDK public archive size differs');
    hash.update(chunk);
  }
  need(bytes === size && 'sha512-' + hash.digest('base64') === receipt.integrity, 'SDK public archive integrity differs');
  return true;
}
function advancesLatest(version, latest) {
  if (latest === undefined) return true;
  need(/^\d+\.\d+\.\d+$/.test(latest), 'SDK current latest version is invalid');
  const current = latest.split('.').map(BigInt), next = version.split('.').map(BigInt);
  const firstChange = next.findIndex((part, index) => part !== current[index]);
  return firstChange >= 0 && next[firstChange] > current[firstChange];
}
async function main() {
  const args = process.argv.slice(2).filter(value => value !== '--');
  need(args.length === 0 || args.length === 1 && ['--check', '--verify'].includes(args[0]), 'Usage: deploy.js [--check|--verify]');
  const parent = path.join(os.homedir(), '.aglit-ai/pipelines/staging/sdk');
  const evidence = require('../../../scripts/deploy/package-receipt-files.cjs');
  evidence.canonical(parent); fs.mkdirSync(parent, {recursive: true, mode: 0o700}); evidence.directory(parent);
  const selected = releaseVersion();
  need(/^\d+\.\d+\.\d+$/.test(selected), 'SDK source version is invalid');
  const directory = path.join(parent, selected); evidence.canonical(directory); fs.mkdirSync(directory, {mode: 0o700, recursive: true}); evidence.directory(directory);
  const stage = path.join(directory, 'package'); evidence.canonical(stage); fs.mkdirSync(stage, {mode: 0o700, recursive: true}); evidence.directory(stage);
  const manifest = prepare(stage, {check: args[0] === '--check'}), config = path.join(directory, 'pack-npmrc');
  evidence.canonical(config);
  if (fs.existsSync(config)) {
    const held = fs.lstatSync(config);
    need(held.isFile() && !held.isSymbolicLink() && held.nlink === 1 && fs.readFileSync(config, 'utf8') === 'registry=' + registry + '\n', 'SDK pack configuration changed');
  } else evidence.exclusive(config, 'registry=' + registry + '\n');
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_|^node_auth_token$|^npm_token$/i.test(key)));
  const options = {cwd: stage, env: {...environment, NPM_CONFIG_USERCONFIG: config}};
  const checkpoint = path.join(directory, 'checked-package.json'), members = inventory(stage);
  let receipt;
  if (fs.existsSync(checkpoint)) {
    receipt = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
    need(receipt.kind === 'aglit-sdk-npm-publication-v1' && receipt.name === manifest.name && receipt.version === manifest.version && receipt.directory === stage && receipt.artifact === path.join(directory, 'aglit-ai-sdk-' + manifest.version + '.tgz') && JSON.stringify(receipt.files) === JSON.stringify(members), 'SDK retained package changed; preserve it for reconciliation');
    const scanned = inspect(receipt.artifact); need(scanned.sha256 === receipt.sha256 && scanned.integrity === receipt.integrity, 'SDK retained artifact changed');
  } else {
    const packed = JSON.parse(npm(['pack', '.', '--ignore-scripts', '--json', '--logs-max=0', '--pack-destination', directory], options));
    need(packed.length === 1 && packed[0].name === manifest.name && packed[0].version === manifest.version && packed[0].filename === 'aglit-ai-sdk-' + manifest.version + '.tgz', 'SDK package binding failed');
    const artifact = path.join(directory, packed[0].filename), scanned = inspect(artifact);
    need(scanned.integrity === packed[0].integrity, 'SDK complete archive integrity differs');
    receipt = {kind: 'aglit-sdk-npm-publication-v1', name: manifest.name, version: manifest.version, directory: stage, artifact, integrity: scanned.integrity, sha256: scanned.sha256, files: members};
    fs.writeFileSync(checkpoint, JSON.stringify(receipt) + '\n', {flag: 'wx', mode: 0o600});
  }
  if (args[0] === '--check') { console.log(JSON.stringify({...receipt, published: false})); return; }
  const intentFile = path.join(parent, 'publication-' + manifest.version + '.json');
  const readIntent = () => {
    const saved = evidence.read(intentFile);
    if (!saved) return null;
    const intent = JSON.parse(saved.bytes);
    need(['kind', 'name', 'version', 'sha256', 'integrity'].every(key => intent?.[key] === receipt[key]),
      'SDK version has a different retained publication; preserve both packages for reconciliation');
    return intent;
  };
  const deferAcceptedReadback = () => readIntent()?.accepted === true &&
    retainAcceptedPublication(manifest.name, manifest.version);
  const readPublic = () => readPublicPackage(manifest, receipt.integrity);
  const isCurrent = value => value.latest === manifest.version && archiveAvailable(value.version, receipt);
  if (args[0] === '--verify') {
    let current;
    try {
      current = await readPublic();
      if (await isCurrent(current)) {
        console.log(JSON.stringify({...receipt, published: true, reused: true}));
        return;
      }
    } catch (error) {
      if (!isRegistryReadUnavailable(error)) throw error;
    }
    if (current?.latest !== manifest.version) {
      need(advancesLatest(manifest.version, current?.latest), 'SDK latest has already advanced');
    }
    if (deferAcceptedReadback()) return;
    throw Error('SDK public version is not available yet');
  }
  const publicationConfig = path.join(directory, 'publication-npmrc');
  const writeRegistry = (args, beforeWrite) => {
    const token = require('../../../scripts/dev/deployer-secrets.cjs').readSecretText('npm-publish-token');
    need(/^npm_[A-Za-z0-9_]{20,1000}$/.test(token), 'SDK company publishing credential unavailable');
    try {
      fs.writeFileSync(publicationConfig, 'registry=' + registry + '\n//registry.npmjs.org/:_authToken=' + token + '\n', {mode: 0o600});
      beforeWrite?.();
      return npm([...args, '--registry', registry, '--logs-max=0', '--json'], {...options, env: {...options.env, NPM_CONFIG_USERCONFIG: publicationConfig}});
    } finally { fs.writeFileSync(publicationConfig, 'registry=' + registry + '\n', {mode: 0o600}); }
  };
  try {
    const initial = await readPublic();
    if (await isCurrent(initial)) {
      console.log(JSON.stringify({...receipt, published: true, reused: true}));
      return;
    }
    need(initial.latest === manifest.version || advancesLatest(manifest.version, initial.latest), 'SDK latest has already advanced');
    // A release uploaded by earlier tooling may already be latest while its archive propagates.
    if (initial.latest !== manifest.version || !initial.version) {
      const previous = readIntent();
      if (previous) {
        need(previous.accepted === true, 'SDK previous upload outcome is uncertain; reconcile its retained publication before retrying');
      } else {
        need(!initial.version && initial.latest !== manifest.version, 'SDK public version has no retained publication');
        writeRegistry(['publish', '.', '--ignore-scripts', '--access', 'public', '--tag', uploadTag], () => {
          fs.writeFileSync(intentFile, JSON.stringify({...receipt, accepted: false}) + '\n', {flag: 'wx', mode: 0o600});
        });
        fs.writeFileSync(intentFile, JSON.stringify({...receipt, accepted: true}) + '\n', {mode: 0o600});
      }
    }
    let tagRequested = false;
    async function finish(value) {
      if (!await archiveAvailable(value.version, receipt)) return false;
      if (value.latest === manifest.version) return true;
      if (tagRequested) return false;
      const fresh = await readPublic();
      if (fresh.latest === manifest.version) return true;
      need(fresh.version && fresh.uploaded === manifest.version && advancesLatest(manifest.version, fresh.latest), 'SDK upload tag or latest changed before publication');
      writeRegistry(['dist-tag', 'add', manifest.name + '@' + manifest.version, 'latest']);
      tagRequested = true;
      return false;
    }
    console.log(JSON.stringify({...receipt, accepted: true, published: false}));
    if (await finish(await readPublic())) { console.log(JSON.stringify({...receipt, published: true})); return; }
    if (retainAcceptedPublication(manifest.name, manifest.version)) return;
    const deadline = Date.now() + registryReadbackBudgetMs;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, registryRetryIntervalMs));
      if (await finish(await readPublic())) { console.log(JSON.stringify({...receipt, published: true})); return; }
    }
    throw Error('SDK upload accepted; public availability remains pending. Reconcile this version before another publication.');
  } catch (error) {
    // An accepted upload can wait for registry readback. A registry write error
    // keeps its original outcome, including the fence on an uncertain upload.
    if (!isRegistryReadUnavailable(error) || !deferAcceptedReadback()) throw error;
  }
}
module.exports = {prepare};
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
