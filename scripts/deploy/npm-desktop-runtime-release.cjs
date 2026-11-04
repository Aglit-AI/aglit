'use strict';
// Native build authority and inspection precede every byte admitted to npm.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const {execFileSync, spawnSync} = require('node:child_process');
const files = require('./package-receipt-files.cjs');
const builds = require('./package-build-receipt.cjs');
const contract = require('./npm-runtime-contract.cjs');
const registry = require('./npm-runtime-readiness.cjs');
const npm = require('./npm-publishing-client.cjs');
const release = require('./github-package-release.cjs');
const privacy = require('./release-privacy-policy.cjs');
const root = path.resolve(__dirname, '../..'), packageRoot = path.join(root, 'packages/desktop-app');
const need = files.need, sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stamp = value => ['dev', 'ino', 'size', 'mode', 'uid', 'gid', 'nlink', 'mtimeNs', 'ctimeNs'].map(key => String(value[key])).join(':');
const platform = () => process.platform === 'darwin' && process.arch === 'arm64' ? 'mac' : process.platform === 'win32' && process.arch === 'x64' ? 'win' : null;
async function publisherToken() {
  const keychain = require('../dev/deployer-secrets.cjs');
  const before = keychain.describeSecret('npm-publish-token');
  const token = keychain.readSecretText('npm-publish-token');
  need(/^npm_[A-Za-z0-9_]{20,1000}$/.test(token), 'NPM_RUNTIME_PUBLISHING_CREDENTIAL');
  const response = await registry.request('https://registry.npmjs.org/-/whoami', {headers: {Authorization: 'Bearer ' + token}});
  const text = await response.text();
  need(response.ok && Buffer.byteLength(text) <= 4096, 'NPM_RUNTIME_COMPANY_PUBLISHER_REQUIRED');
  let identity;
  try { identity = JSON.parse(text); } catch { throw Error('NPM_RUNTIME_COMPANY_PUBLISHER_REQUIRED'); }
  need(identity?.username === 'aglit-ai-dev', 'NPM_RUNTIME_COMPANY_PUBLISHER_REQUIRED');
  need(same(before, keychain.describeSecret('npm-publish-token')), 'NPM_RUNTIME_PUBLISHING_CREDENTIAL_CHANGED');
  return token;
}
async function publisherReady() {
  await publisherToken();
  return {kind: 'aglit-npm-publisher-ready-v1', ready: true};
}
// Native bytes keep their original clean Git source. Publication-only tooling
// may be reloaded from an exact committed revision of this same repository.
function capturePublicationSource(directory, source, reviewDirectory = directory) {
  const git = (cwd, args) => execFileSync('git', args, {cwd, encoding:'utf8', timeout:15000, stdio:['ignore','pipe','ignore']}).trim();
  const changed = () => git(directory, ['diff','--name-only','-z','HEAD']).split('\0').filter(Boolean).sort();
  need(git(directory,['rev-parse','HEAD']) === source, 'NPM_RUNTIME_CLEAN_SOURCE_REQUIRED');
  const paths = changed(), allowed = ['scripts/deploy/npm-desktop-runtime-release.cjs','scripts/deploy/scan-npm-runtime.py',
    'scripts/deploy/npm-runtime-readiness.cjs',
    'scripts/deploy/npm-runtime-contract.cjs','scripts/deploy/npm-desktop-runtime.schema.json',
    'scripts/deploy/github-package-release.cjs','scripts/deploy/scan-github-release.py',
    'scripts/deploy/public_technical_literal_provenance.py','scripts/deploy/public-technical-literal-provenance.json',
    'scripts/deploy/public_renderer_literal_provenance.py',
    'scripts/deploy/verify-native-elicitation.cjs',
    'scripts/deploy/pipeline-publication-source-admission.cjs'];
  const held = new Map();
  function codeSnapshot(file) {
    files.canonical(file); const before = fs.lstatSync(file,{bigint:true});
    need(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n && before.size > 0n && before.size <= 1048576n &&
      !(before.mode & 0o022n) && (typeof process.getuid !== 'function' || before.uid === BigInt(process.getuid())), 'NPM_RUNTIME_TOOLING_SOURCE');
    const fd = fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      need(stamp(before) === stamp(fs.fstatSync(fd,{bigint:true})), 'NPM_RUNTIME_TOOLING_SOURCE');
      const bytes = fs.readFileSync(fd);
      need(BigInt(bytes.length) === before.size && stamp(before) === stamp(fs.fstatSync(fd,{bigint:true})) &&
        stamp(before) === stamp(fs.lstatSync(file,{bigint:true})), 'NPM_RUNTIME_TOOLING_SOURCE');
      return {bytes,stamp:stamp(before)};
    } finally { fs.closeSync(fd); }
  }
  if(paths.length) {
    need(paths.length <= allowed.length && paths.every(name => allowed.includes(name)), 'NPM_RUNTIME_CLEAN_SOURCE_REQUIRED');
    files.directory(reviewDirectory);
    const {repositoryIdentity} = require('../../packages/pipeline-app/src/device-pipeline-repository.cjs');
    need(repositoryIdentity(git(directory,['remote','get-url','origin'])) === repositoryIdentity(git(reviewDirectory,['remote','get-url','origin'])), 'NPM_RUNTIME_TOOLING_REPOSITORY');
    const reviewed = git(reviewDirectory,['rev-parse','refs/remotes/origin/master']);
    need(/^[a-f0-9]{40}$/.test(reviewed), 'NPM_RUNTIME_TOOLING_SOURCE');
    execFileSync('git',['merge-base','--is-ancestor',source,reviewed],{cwd:directory,timeout:15000,stdio:'ignore'});
    for(const name of paths) {
      const file = path.join(directory,name), current = codeSnapshot(file);
      const expected = execFileSync('git',['show',reviewed+':'+name],{cwd:directory,timeout:15000,maxBuffer:1024**2});
      need(current.bytes.equals(expected), 'NPM_RUNTIME_TOOLING_SOURCE');
      held.set(file,current);
    }
    console.log(JSON.stringify({phase:'publication-tooling-source',sourceCommit:source,toolingCommit:reviewed,files:paths}));
  }
  return () => {
    need(git(directory,['rev-parse','HEAD']) === source && JSON.stringify(changed()) === JSON.stringify(paths), 'NPM_RUNTIME_CLEAN_SOURCE_REQUIRED');
    for(const [file,snapshot] of held) { const current = codeSnapshot(file); need(current.stamp === snapshot.stamp && current.bytes.equals(snapshot.bytes), 'NPM_RUNTIME_TOOLING_SOURCE'); }
  };
}
function original({publication = true, channel, acceptance} = {}) {
  need(typeof publication === 'boolean', 'NPM_RUNTIME_PREPARATION_MODE');
  const native = platform(); need(native, 'NPM_RUNTIME_NATIVE_PLATFORM');
  const file = path.join(root, '.deploy-state/desktop-app-package.json'), held = files.read(file);
  need(held, 'NPM_RUNTIME_SELECTED_BUILD_REQUIRED');
  const built = JSON.parse(held.bytes); builds.validateBuild(built, 'desktop-app', native);
  const acceptanceContext = {packageName:'desktop-app',sourceRoot:root,source:built.source,version:built.version,channel,buildReceiptPath:file};
  const acceptedPolicy = native === 'win' && built.windowsSigningPolicy === 'unsigned-build-only'
    ? require('./package-windows-publication-acceptance.cjs').publicationPolicy(acceptance, acceptanceContext) : null;
  need(built.windowsSigningPolicy === 'signed' || native === 'win' && (built.windowsSigningPolicy === 'unsigned-user-accepted' || acceptedPolicy === 'unsigned-user-accepted'), 'NPM_RUNTIME_RELEASE_BUILD_REQUIRED');
  need(require('./package-release-version.cjs').packageVersion(root, 'desktop-app', built.source, built.continuous) === built.version, 'NPM_RUNTIME_SELECTED_VERSION');
  const sourceUnchanged = capturePublicationSource(root, built.source, process.env.AGLIT_DEPLOY_CONFIG_ROOT || root);
  const admission = require('./package-source-policy.cjs').publication(root, 'desktop-app', native, built.source, built);
  const sourceAdmission = admission ?? (publication ? require('./pipeline-publication-source-admission.cjs').admitPipelinePublication({root,packageName:'desktop-app',platform:native,source:built.source}) : undefined);
  const assert = () => { files.unchanged(file, held); sourceUnchanged(); sourceAdmission?.assertUnchanged();
    if (acceptedPolicy) require('./package-windows-publication-acceptance.cjs').publicationPolicy(acceptance, acceptanceContext);
  };
  assert();
  // Re-inspection of retained bytes grants no publication authority.
  if (publication) release.latestSourceAdmission('desktop-app', native, built.source, sourceAdmission);
  // Project consent for inspection/publication without changing the immutable
  // original build receipt or the source-admission input.
  return {file, held, built: acceptedPolicy ? {...built, windowsSigningPolicy:acceptedPolicy} : built, admission:sourceAdmission, assert};
}
async function withOriginal(channel, options, action) {
  let acceptance;
  try {
    if (platform() === 'win') {
      const file = path.join(root, '.deploy-state/desktop-app-package.json'), held = files.read(file);
      need(held, 'NPM_RUNTIME_SELECTED_BUILD_REQUIRED');
      const built = JSON.parse(held.bytes);
      if (built.windowsSigningPolicy === 'unsigned-build-only') acceptance = await require('./package-windows-publication-acceptance.cjs').admit({
        packageName:'desktop-app',sourceRoot:root,source:built.source,version:built.version,channel,buildReceiptPath:file,
      });
    }
    return await action(original({...options,channel,acceptance}));
  } finally { acceptance?.close(); }
}
function payload(directory, relative, bytes) {
  const file = path.join(directory, relative); fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  fs.writeFileSync(file, bytes, {flag: 'wx', mode: 0o644});
  return {path: relative, size: bytes.length, sha256: sha(bytes)};
}
function packageManifest(version, native, description, relative, extra = {}) {
  return {name: '@aglit-ai/cli', version, description, license: 'UNLICENSED', files: [relative], os: [native === 'mac' ? 'darwin' : 'win32'], cpu: [native === 'mac' ? 'arm64' : 'x64'], ...extra, publishConfig: {access: 'public'}};
}
function savePackage(directory, role, manifest, content) {
  fs.writeFileSync(path.join(directory, 'package.json'), json(manifest), {flag: 'wx', mode: 0o644});
  const inputs = Object.fromEntries(['package.json', content.path].map(name => [name, stamp(fs.lstatSync(path.join(directory, name), {bigint: true}))]));
  return {role, directory, manifest, payloads: [content], inputs};
}
function unchangedPackage(item) {
  for (const [name, expected] of Object.entries(item.inputs)) need(stamp(fs.lstatSync(path.join(item.directory, name), {bigint: true})) === expected, 'NPM_RUNTIME_STAGED_INPUT_CHANGED');
}
// Pure artifact transformation; its caller supplies native-inspected archive facts.
function splitArchive(archive, runtime, directory) {
  contract.platformKey(runtime.platform);
  const before = fs.lstatSync(archive, {bigint: true});
  need(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n && before.size > 0n && before.size <= 2147483648n, 'NPM_RUNTIME_ARCHIVE_REQUIRED');
  const descriptor = {kind: runtime.windowsSigningPolicy ? 'aglit-cli-desktop-runtime-v4' : 'aglit-cli-desktop-runtime-v3', ...runtime, chunks: []}, packages = [];
  const fd = fs.openSync(archive, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  const digest = crypto.createHash('sha256'), digest512 = crypto.createHash('sha512'), buffer = Buffer.alloc(1024 ** 2); let position = 0;
  try {
    need(stamp(fs.fstatSync(fd, {bigint: true})) === stamp(before), 'NPM_RUNTIME_ARCHIVE_CHANGED');
    for (let index = 0; position < Number(before.size); index++) {
      need(index < 32, 'NPM_RUNTIME_PART_BUDGET');
      const suffix = String(index).padStart(2, '0'), version = contract.runtimeVersion(runtime.version, runtime.platform) + '.part-' + suffix;
      const output = path.join(directory, 'part-' + suffix); files.exclusiveDirectory(output); files.exclusiveDirectory(path.join(output, 'runtime'));
      const file = path.join(output, 'runtime/part.bin'), target = fs.openSync(file, 'wx', 0o644);
      const part256 = crypto.createHash('sha256'), part512 = crypto.createHash('sha512'); let size = 0;
      try {
        while (size < 64 * 1024 ** 2 && position < Number(before.size)) {
          const count = fs.readSync(fd, buffer, 0, Math.min(buffer.length, 64 * 1024 ** 2 - size), position);
          need(count > 0, 'NPM_RUNTIME_ARCHIVE_TRUNCATED'); const bytes = buffer.subarray(0, count);
          need(fs.writeSync(target, bytes) === count, 'NPM_RUNTIME_PART_WRITE');
          digest.update(bytes); digest512.update(bytes); part256.update(bytes); part512.update(bytes); position += count; size += count;
        }
        fs.fsyncSync(target);
      } finally { fs.closeSync(target); }
      const part = {package: '@aglit-ai/cli', version, installName: '@aglit-ai/desktop-runtime-' + contract.platformKey(runtime.platform) + '-part-' + suffix, file: 'runtime/part.bin', size, sha256: part256.digest('hex'), sha512: part512.digest('base64')};
      descriptor.chunks.push(part);
      packages.push(savePackage(output, 'part', packageManifest(version, runtime.platform, 'Aglit Desktop runtime archive part', part.file), {path: part.file, size, sha256: part.sha256}));
    }
    need(position === runtime.archive.size && digest.digest('hex') === runtime.archive.sha256 && digest512.digest('base64') === runtime.archive.sha512, 'NPM_RUNTIME_INSPECTED_ARCHIVE_DIFFERS');
    need(stamp(before) === stamp(fs.fstatSync(fd, {bigint: true})) && stamp(before) === stamp(fs.lstatSync(archive, {bigint: true})), 'NPM_RUNTIME_ARCHIVE_CHANGED');
  } finally { fs.closeSync(fd); }
  contract.descriptor(descriptor);
  const output = path.join(directory, 'descriptor'); files.exclusiveDirectory(output);
  const dependencies = Object.fromEntries(descriptor.chunks.map(part => [part.installName, 'npm:@aglit-ai/cli@' + part.version]));
  const version = contract.runtimeVersion(runtime.version, runtime.platform);
  const content = payload(output, 'runtime/desktop-runtime.json', Buffer.from(json(descriptor)));
  packages.push(savePackage(output, 'descriptor', packageManifest(version, runtime.platform, runtime.windowsSigningPolicy ? 'Verified Aglit Desktop runtime' : 'Signed Aglit Desktop runtime', content.path, {dependencies}), content));
  return {runtime: descriptor, packages};
}
async function prepare(context) {
  const base = path.join(os.homedir(), '.aglit-ai/pipelines/staging/npm-runtime-' + context.built.platform);
  await files.privateDirectory(base, true);
  const selected = path.join(base, context.built.version + '.json'), previous = files.read(selected);
  if (previous) {
    const plan = JSON.parse(previous.bytes);
    need(same(Object.keys(plan).sort(), Object.keys(require('./npm-runtime-plan.schema.json').properties).sort()), 'NPM_RUNTIME_RETAINED_FIELDS');
    need(plan.kind === 'aglit-npm-runtime-plan-v1' && plan.sourceCommit === context.built.source && plan.buildReceiptSha256 === context.held.sha256, 'NPM_RUNTIME_RETAINED_PLAN_DIFFERS');
    contract.descriptor(plan.runtime);
    const inspection = require('./github-package-contract.cjs').parseReceipt(plan.inspection);
    need(inspection.package === 'desktop-app' && inspection.sourceCommit === plan.sourceCommit && inspection.version === context.built.version && inspection.platform === context.built.platform && (inspection.windowsSigningPolicy || 'signed') === context.built.windowsSigningPolicy && (plan.runtime.windowsSigningPolicy || 'signed') === context.built.windowsSigningPolicy && plan.runtime.sourceCommit === plan.sourceCommit && plan.runtime.platform === inspection.platform && plan.runtime.version === inspection.version, 'NPM_RUNTIME_RETAINED_INSPECTION');
    const zip = inspection.assets.find(item => item.name.endsWith('.zip'));
    need(zip && ['size', 'sha256', 'sha512'].every(key => plan.runtime.archive[key] === zip[key]), 'NPM_RUNTIME_RETAINED_ARCHIVE');
    need(plan.directory === path.join(base, context.built.version) && plan.packages?.length === plan.runtime.chunks.length + 1, 'NPM_RUNTIME_RETAINED_DIRECTORY');
    for (const [index, item] of plan.packages.entries()) {
      const role = index === plan.runtime.chunks.length ? 'descriptor' : 'part';
      need(same(Object.keys(item).sort(), ['directory', 'inputs', 'manifest', 'payloads', 'role']), 'NPM_RUNTIME_RETAINED_PACKAGE_FIELDS');
      need(item.role === role && item.directory === path.join(plan.directory, role === 'descriptor' ? role : 'part-' + String(index).padStart(2, '0')), 'NPM_RUNTIME_RETAINED_PACKAGE');
      const part = plan.runtime.chunks[index], bytes = role === 'descriptor' ? Buffer.from(json(plan.runtime)) : null;
      const expected = role === 'descriptor' ? {path: 'runtime/desktop-runtime.json', size: bytes.length, sha256: sha(bytes)} : {path: part.file, size: part.size, sha256: part.sha256};
      const manifest = role === 'descriptor' ? packageManifest(contract.runtimeVersion(plan.runtime.version, plan.runtime.platform), plan.runtime.platform, plan.runtime.windowsSigningPolicy ? 'Verified Aglit Desktop runtime' : 'Signed Aglit Desktop runtime', expected.path, {dependencies: Object.fromEntries(plan.runtime.chunks.map(item => [item.installName, 'npm:@aglit-ai/cli@' + item.version]))}) : packageManifest(part.version, plan.runtime.platform, 'Aglit Desktop runtime archive part', expected.path);
      need(same(item.manifest, manifest) && same(item.payloads, [expected]) && same(Object.keys(item.inputs).sort(), ['package.json', expected.path].sort()), 'NPM_RUNTIME_RETAINED_CONTENT');
      unchangedPackage(item);
    }
    context.assert(); return {plan, file: selected, original: previous};
  }
  need(same(await builds.assets(context.built.directory, context.built.version, 'desktop-app', context.built.platform), context.built.assets), 'NPM_RUNTIME_SELECTED_ASSETS_CHANGED');
  const directory = path.join(base, context.built.version);
  const zip = context.built.assets.find(asset => asset.name.endsWith('.zip'));
  require('./heavy-deploy-lease-disk-admission.cjs').inspect({mode: 'allocating', allowanceBytes: Math.max(2000000000, zip.size * 3), roots: [base, context.built.directory]});
  // Copy synchronously while the existing native inspector's original allocation
  // reader remains held. No new reader or retirement authority is introduced.
  let created;
  try {
  const plan = release.inspect(context.built.directory, 'desktop-app', context.built.platform, context.built.version, context.built.source, context.built.windowsSigningPolicy, inspection => {
    context.assert();
    const zip = inspection.assets.find(asset => asset.name.endsWith('.zip')); need(zip, 'NPM_RUNTIME_INSPECTED_ZIP_REQUIRED');
    files.exclusiveDirectory(directory); created = fs.lstatSync(directory, {bigint: true});
    const runtime = {...(inspection.windowsSigningPolicy ? {windowsSigningPolicy: inspection.windowsSigningPolicy} : {}), platform: inspection.platform, version: inspection.version, sourceCommit: inspection.sourceCommit, archive: {name: 'desktop.zip', size: zip.size, sha256: zip.sha256, sha512: zip.sha512}};
    return {kind: 'aglit-npm-runtime-plan-v1', directory, sourceCommit: context.built.source, buildReceiptSha256: context.held.sha256, inspection, ...splitArchive(path.join(context.built.directory, zip.name), runtime, directory)};
  });
  context.assert(); need(Buffer.byteLength(json(plan)) <= 65536, 'NPM_RUNTIME_PLAN_BUDGET');
  files.exclusive(selected, json(plan)); return {plan, file: selected, original: files.read(selected)};
  } catch (error) {
    // Only this invocation's unpublished generated copies may be retired. A
    // process interruption or unknown output remains available for reconciliation.
    if (created && !fs.existsSync(selected)) {
      try { discardIncomplete(directory, base, created); }
      catch { console.warn('Incomplete npm preparation retained for reconciliation.'); }
    }
    throw error;
  }
}
function discardIncomplete(directory, base, original) {
  need(path.dirname(directory) === base && fs.realpathSync(directory) === directory, 'NPM_RUNTIME_PREPARATION_SCOPE');
  const current = fs.lstatSync(directory, {bigint: true});
  need(current.isDirectory() && current.dev === original.dev && current.ino === original.ino && current.uid === original.uid, 'NPM_RUNTIME_PREPARATION_OWNER');
  const leaves = [], directories = [];
  for (const name of fs.readdirSync(directory)) {
    need(/^(?:part-(?:[0-2][0-9]|3[01])|descriptor)$/.test(name), 'NPM_RUNTIME_PREPARATION_UNKNOWN');
    const item = path.join(directory, name); files.directory(item, true);
    for (const member of fs.readdirSync(item)) {
      need(['runtime', 'package.json'].includes(member), 'NPM_RUNTIME_PREPARATION_UNKNOWN');
      if (member === 'runtime') {
        const runtime = path.join(item, member); files.directory(runtime, true);
        for (const payload of fs.readdirSync(runtime)) {
          need(payload === (name === 'descriptor' ? 'desktop-runtime.json' : 'part.bin'), 'NPM_RUNTIME_PREPARATION_UNKNOWN');
          leaves.push(path.join(runtime, payload));
        }
        directories.push(runtime);
      } else leaves.push(path.join(item, member));
    }
    directories.push(item);
  }
  for (const file of leaves) {
    const value = fs.lstatSync(file); need(value.isFile() && !value.isSymbolicLink() && value.nlink === 1 && fs.realpathSync(file) === file, 'NPM_RUNTIME_PREPARATION_FILE');
  }
  for (const file of leaves) fs.unlinkSync(file);
  for (const item of directories) fs.rmdirSync(item);
  fs.rmdirSync(directory);
}
function scan(artifact, item) {
  const request = {kind: 'aglit-npm-runtime-inspection-v1', privacy: privacy.readPolicy(), manifest: item.manifest, payloads: item.payloads};
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', [path.join(__dirname, 'scan-npm-runtime.py'), artifact], {input: JSON.stringify(request), encoding: 'utf8', timeout: 120000, maxBuffer: 65536, windowsHide: true});
  if(result.error || result.status !== 0) { const reason = result.stderr?.match(/^npm runtime privacy rejected: ([a-z0-9-]{1,80})$/m)?.[1]; if(reason)console.error(JSON.stringify({phase:'npm-runtime-package-inspection',reason})); }
  need(!result.error && result.status === 0, 'NPM_RUNTIME_PACKAGE_PRIVACY');
  const receipt = JSON.parse(result.stdout); need(receipt.name === item.manifest.name && receipt.version === item.manifest.version, 'NPM_RUNTIME_PACK_BINDING'); return receipt;
}
async function download(metadata, file) {
  const response = await fetch(metadata.dist.tarball, {redirect: 'error', signal: AbortSignal.timeout(180000)});
  need(response.ok && response.body, 'NPM_RUNTIME_DOWNLOAD');
  const fd = fs.openSync(file, 'wx', 0o600), hash = crypto.createHash('sha512'); let size = 0;
  try { for await (const bytes of response.body) { size += bytes.length; need(size <= 70 * 1024 ** 2, 'NPM_RUNTIME_DOWNLOAD_BUDGET'); hash.update(bytes); need(fs.writeSync(fd, bytes) === bytes.length, 'NPM_RUNTIME_DOWNLOAD_WRITE'); } fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  need('sha512-' + hash.digest('base64') === metadata.dist.integrity, 'NPM_RUNTIME_DOWNLOAD_INTEGRITY');
}
async function waitPublishedPackages(packages, context) {
  for (let attempt = 0; attempt < 60; attempt++) {
    context.assert(); const waiting = [];
    for (const item of packages) {
      const value = await registry.manifest(item.version);
      if (!value) waiting.push(item);
      else need(value.dist.integrity === item.integrity, 'NPM_RUNTIME_PUBLIC_INTEGRITY');
    }
    if (!waiting.length) { context.assert(); return; }
    await new Promise(resolve => setTimeout(resolve, 15000)); context.assert();
  }
  throw Error('NPM_RUNTIME_ACCEPTED_AVAILABILITY_PENDING');
}
async function publishPackage(item, context, token, native, deferReadback = false) {
  need(typeof deferReadback === 'boolean', 'NPM_RUNTIME_READBACK_MODE');
  context.assert(); unchangedPackage(item); const config = path.join(item.directory, 'npmrc');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_|^node_auth_token$|^npm_token$/i.test(key)));
  const previousConfig = files.read(config);
  if (previousConfig) files.replace(config, 'registry=https://registry.npmjs.org/\n', previousConfig);
  else files.exclusive(config, 'registry=https://registry.npmjs.org/\n');
  const options = {cwd: item.directory, env: {...env, NPM_CONFIG_USERCONFIG: config, NPM_CONFIG_FETCH_TIMEOUT: '1800000'}, timeout: 1800000};
  const metadata = await registry.manifest(item.manifest.version);
  try {
    if (metadata) {
      const saved = path.join(item.directory, 'registry-source.tgz');
      if (!fs.existsSync(saved)) await download(metadata, saved);
      const receipt = scan(saved, item); unchangedPackage(item); need(receipt.integrity === metadata.dist.integrity, 'NPM_RUNTIME_EXISTING_CONTENT_DIFFERS');
      return {version: metadata.version, integrity: metadata.dist.integrity};
    }
    const packed = JSON.parse(npm.run(packageRoot, ['pack', '.', '--ignore-scripts', '--json', '--logs-max=0', '--pack-destination', item.directory], options));
    need(packed.length === 1 && /^[a-z0-9.-]+\.tgz$/.test(packed[0].filename), 'NPM_RUNTIME_PACK_INVENTORY');
    const receipt = scan(path.join(item.directory, packed[0].filename), item);
    unchangedPackage(item);
    need(receipt.integrity === packed[0].integrity, 'NPM_RUNTIME_PACK_INTEGRITY');
    const intentFile = path.join(item.directory, 'publication.json'), held = files.read(intentFile);
    let previous;
    if (held) {
      previous = JSON.parse(held.bytes);
      need(Object.keys(previous).sort().join(',') === 'accepted,integrity,version' && previous.version === item.manifest.version && previous.integrity === receipt.integrity && typeof previous.accepted === 'boolean', 'NPM_RUNTIME_UPLOAD_UNCERTAIN');
      if (!previous.accepted) {
        const closedAttempts = require('./pipeline-publication-source-admission.cjs').assertClosedPublisherAttempts(context.admission);
        console.log(JSON.stringify({phase: 'npm-runtime-immutable-retry', version: item.manifest.version, closedAttempts}));
      }
    } else files.exclusive(intentFile, json({version: item.manifest.version, integrity: receipt.integrity, accepted: false}));
    if (!previous?.accepted) {
      fs.appendFileSync(config, '//registry.npmjs.org/:_authToken=' + token + '\n'); context.assert();
      console.log(JSON.stringify({phase: 'npm-runtime-upload', version: item.manifest.version, role: item.role}));
      // npm versions cannot be overwritten. Reuse only the exact inspected tarball;
      // an ambiguous response still requires authoritative registry integrity.
      try {
        npm.run(packageRoot, ['publish', path.join(item.directory, packed[0].filename), '--ignore-scripts', '--access', 'public', '--registry=https://registry.npmjs.org/', '--tag', 'runtime-' + contract.platformKey(native) + '-staged', '--logs-max=0', '--json'], options);
      } catch (error) {
        const observed = await registry.manifest(item.manifest.version);
        if (!observed) throw error;
        need(observed.dist.integrity === receipt.integrity, 'NPM_RUNTIME_PUBLIC_INTEGRITY');
      }
      files.replace(intentFile, json({version: item.manifest.version, integrity: receipt.integrity, accepted: true}), files.read(intentFile));
    }
    const published = {version: item.manifest.version, integrity: receipt.integrity};
    // Native acceptance is durable, but it is not public visibility. Runtime
    // parts and their descriptor upload sequentially before sharing one wait.
    if (!deferReadback) await waitPublishedPackages([published], context);
    context.assert(); return published;
  } finally { fs.writeFileSync(config, 'registry=https://registry.npmjs.org/\n', {mode: 0o600}); }
}
async function publish(channel) {
  contract.runtimeTag(platform(), channel);
  return withOriginal(channel, {}, context => publishOriginal(context, channel));
}
async function publishOriginal(context, channel) {
  const version = contract.runtimeVersion(context.built.version, context.built.platform);
  let existing;
  try { existing = await registry.qualifiedVersion(context.built.platform, version); }
  catch (error) { need(['NPM_RUNTIME_CHANNEL_UNAVAILABLE', 'NPM_RUNTIME_QUALIFICATION_UNAVAILABLE'].includes(error.message), error.message); }
  if (existing) {
    need(existing.sourceCommit === context.built.source && existing.archiveSha256 === context.built.assets.find(asset => asset.name.endsWith('.zip'))?.sha256, 'NPM_RUNTIME_EXISTING_QUALIFICATION_DIFFERS');
    return promote(context, channel, version);
  }
  const prepared = await prepare(context), plan = prepared.plan;
  const token = await publisherToken();
  const published = [];
  for (const item of plan.packages) published.push(await publishPackage(item, context, token, context.built.platform, true));
  // Every immutable package must pass public company/integrity readback before
  // qualification exists. Qualification and promotion retain their strict gates.
  await waitPublishedPackages(published, context);
  const qualification = contract.qualification({kind: 'aglit-npm-runtime-qualification-v1', runtimeVersion: contract.runtimeVersion(plan.runtime.version, plan.runtime.platform), platform: plan.runtime.platform, sourceCommit: plan.sourceCommit, archive: plan.runtime.archive, packages: published, inspection: plan.inspection});
  const qdir = path.join(plan.directory, 'qualification');
  let qpackage;
  if (fs.existsSync(qdir)) {
    const manifest = JSON.parse(fs.readFileSync(path.join(qdir, 'package.json'), 'utf8'));
    need(same(manifest.aglitRuntimeQualification, qualification), 'NPM_RUNTIME_QUALIFICATION_CHANGED');
    const bytes = Buffer.from(json(qualification));
    qpackage = {role: 'qualification', directory: qdir, manifest, payloads: [{path: 'runtime/release-inspection.json', size: bytes.length, sha256: sha(bytes)}], inputs: Object.fromEntries(['package.json', 'runtime/release-inspection.json'].map(name => [name, stamp(fs.lstatSync(path.join(qdir, name), {bigint: true}))]))};
  } else {
    files.exclusiveDirectory(qdir);
    const content = payload(qdir, 'runtime/release-inspection.json', Buffer.from(json(qualification)));
    qpackage = savePackage(qdir, 'qualification', packageManifest(qualification.runtimeVersion + '.qualification', plan.runtime.platform, 'Native-inspected Aglit Desktop npm release', content.path, {aglitRuntimeQualification: qualification}), content);
  }
  await publishPackage(qpackage, context, token, context.built.platform);
  context.assert(); files.unchanged(prepared.file, prepared.original);
  const result = await promote(context, channel, qualification.runtimeVersion);
  const evidence = path.join(path.dirname(prepared.file), context.built.version + '-published-' + channel + '.json');
  if (!fs.existsSync(evidence)) files.exclusive(evidence, json(result));
  try { cleanup(plan.packages.concat(qpackage), plan.directory); }
  catch { console.warn('NPM runtime verified; redundant staging retained because its exact cleanup scope could not be confirmed.'); }
  console.log(JSON.stringify({phase: 'npm-runtime-published', ...result})); return result;
}
function runPromotion(args, options, diagnosticFile) {
  const fd = fs.openSync(diagnosticFile,'wx',0o600);
  try { return npm.run(packageRoot,args,{...options,stdio:['ignore',fd,fd]}); }
  catch(error) {
    const size = fs.fstatSync(fd).size;
    const code = size <= 65536 ? fs.readFileSync(diagnosticFile,'utf8').match(/npm error code ([A-Z0-9_]{1,40})/)?.[1] : undefined;
    console.error(JSON.stringify({phase:'npm-runtime-promotion-failed',npmCode:code||'unknown',diagnostic:path.basename(diagnosticFile)}));
    throw error;
  } finally { fs.closeSync(fd); }
}
async function promote(context, channel, version) {
  const qualified = await registry.qualifiedVersion(context.built.platform, version);
  need(qualified.sourceCommit === context.built.source && qualified.archiveSha256 === context.built.assets.find(asset => asset.name.endsWith('.zip'))?.sha256, 'NPM_RUNTIME_PROMOTION_SOURCE_DIFFERS');
  const tag = contract.runtimeTag(context.built.platform, channel), current = await registry.manifest(tag);
  if (current && current.version !== version) {
    const match = /^(\d+)\.(\d+)\.(\d+)-runtime\./.exec(current.version); need(match, 'NPM_RUNTIME_CHANNEL_IDENTITY');
    const before = match.slice(1).map(Number), next = context.built.version.split('.').map(Number), at = next.findIndex((value, index) => value !== before[index]);
    need(at >= 0 && next[at] > before[at], 'NPM_RUNTIME_SUPERSEDED');
  }
  context.assert();
  if (current?.version !== version) {
    const base = path.join(os.homedir(), '.aglit-ai/pipelines/staging/npm-runtime-' + context.built.platform); await files.privateDirectory(base, true);
    const config = path.join(base, 'promotion-' + crypto.randomUUID() + '-npmrc');
    const token = await publisherToken();
    files.exclusive(config, 'registry=https://registry.npmjs.org/\n//registry.npmjs.org/:_authToken=' + token + '\n');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_|^node_auth_token$|^npm_token$/i.test(key)));
    try { runPromotion(['--global', 'dist-tag', 'add', '@aglit-ai/cli@' + version, tag, '--registry=https://registry.npmjs.org/', '--logs-max=0'], {cwd: base, env: {...env, NPM_CONFIG_USERCONFIG: config}},path.join(base,'promotion-'+crypto.randomUUID()+'.log')); }
    finally { fs.writeFileSync(config, 'registry=https://registry.npmjs.org/\n', {mode: 0o600}); }
  }
  const result = await verify(channel); context.assert();
  return result;
}
function cleanup(packages, directory) {
  // Only redundant, fully published data copies are removed. The original signed
  // native output and private plan/inspection/qualification receipts are retained.
  for (const item of packages) {
    unchangedPackage(item); files.directory(item.directory, true);
    need(item.directory.startsWith(directory + path.sep) && fs.realpathSync(item.directory) === item.directory, 'NPM_RUNTIME_CLEANUP_SCOPE');
    const allowed = new Set(['package.json', 'runtime', 'npmrc', 'registry-source.tgz', 'publication.json', 'aglit-ai-cli-' + item.manifest.version + '.tgz']);
    const entries = fs.readdirSync(item.directory); need(entries.every(name => allowed.has(name)), 'NPM_RUNTIME_CLEANUP_UNKNOWN_OUTPUT');
    const runtime = path.join(item.directory, 'runtime'); files.directory(runtime, true);
    need(same(fs.readdirSync(runtime), [path.basename(item.payloads[0].path)]), 'NPM_RUNTIME_CLEANUP_PAYLOAD');
    for (const file of [path.join(runtime, path.basename(item.payloads[0].path)), ...entries.filter(name => name !== 'runtime').map(name => path.join(item.directory, name))]) {
      const stat = fs.lstatSync(file); need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && fs.realpathSync(file) === file, 'NPM_RUNTIME_CLEANUP_FILE');
    }
  }
  for (const item of packages) {
    const runtime = path.join(item.directory, 'runtime');
    fs.unlinkSync(path.join(runtime, path.basename(item.payloads[0].path))); fs.rmdirSync(runtime);
    for (const name of fs.readdirSync(item.directory)) fs.unlinkSync(path.join(item.directory, name));
    fs.rmdirSync(item.directory);
  }
  need(fs.readdirSync(directory).length === 0, 'NPM_RUNTIME_CLEANUP_REMAINDER'); fs.rmdirSync(directory);
}
async function verify(channel) {
  return withOriginal(channel, {}, async context => {
    const result = await registry.ready(context.built.platform, channel);
    need(result.sourceCommit === context.built.source && result.version === context.built.version, 'NPM_RUNTIME_PUBLIC_SOURCE_DIFFERS');
    const zip = context.built.assets.find(asset => asset.name.endsWith('.zip')); need(result.archiveSha256 === zip?.sha256, 'NPM_RUNTIME_PUBLIC_ARCHIVE_DIFFERS');
    context.assert(); return result;
  });
}
async function preflight(channel = 'stable') {
  return withOriginal(channel, {}, context => {
    const zip = context.built.assets.find(asset => asset.name.endsWith('.zip'));
    npm.entry(packageRoot); context.assert();
    require('./heavy-deploy-lease-disk-admission.cjs').inspect({mode: 'allocating', allowanceBytes: Math.max(2000000000, zip.size * 3), roots: [context.built.directory, path.join(os.homedir(), '.aglit-ai/pipelines/staging')]});
    return {platform: context.built.platform, version: context.built.version, sourceCommit: context.built.source, buildReceiptSha256: context.held.sha256, archiveSha256: zip.sha256, nativeInspection: 'required-during-prepare', published: false};
  });
}
module.exports = {splitArchive, prepare, publish, verify, preflight, publisherReady, capturePublicationSource};
if (require.main === module) {
  const args = process.argv.slice(2).filter(value => value !== '--');
  (async () => {
    if (args.length === 1 && args[0] === '--publisher-ready') console.log(JSON.stringify(await publisherReady()));
    else if (['--preflight','--prepare'].includes(args[0]) && (args.length === 1 || args.length === 3 && args[1] === '--channel' && ['canary','stable'].includes(args[2]))) {
      const channel = args[2] ?? 'stable';
      if (args[0] === '--preflight') console.log(JSON.stringify(await preflight(channel)));
      else { const prepared = await withOriginal(channel, {publication: false}, prepare); console.log(JSON.stringify({prepared: true, file: prepared.file, published: false})); }
    }
    else if (args.length === 3 && ['--publish', '--verify'].includes(args[0]) && args[1] === '--channel' && ['canary', 'stable'].includes(args[2])) console.log(JSON.stringify(await (args[0] === '--publish' ? publish(args[2]) : verify(args[2]))));
    else throw Error('Use --publisher-ready, --preflight|--prepare [--channel canary|stable], or --publish|--verify --channel canary|stable');
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
