'use strict';
// Native build authority and channel-specific qualification precede npm writes.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const {execFile, execFileSync, spawnSync} = require('node:child_process');
const {isDeepStrictEqual} = require('node:util');
const files = require('./package-receipt-files.cjs');
const builds = require('./package-build-receipt.cjs');
const contract = require('./npm-runtime-contract.cjs');
const registry = require('./npm-runtime-readiness.cjs');
const npm = require('./npm-publishing-client.cjs');
const release = require('./github-package-release.cjs');
const privacy = require('./release-privacy-policy.cjs');
const root = path.resolve(__dirname, '../..'), packageRoot = path.join(root, 'packages/cli');
const need = files.need, sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const failureCode = error => [error?.code, error?.message].find(value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(value)) ??
  (error instanceof SyntaxError ? 'INVALID_JSON' : 'NPM_RUNTIME_UNCLASSIFIED_ERROR');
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
function capturePublicationSource(directory, source, reviewDirectory = directory, staging = false, strict = false) {
  need(typeof strict === 'boolean', 'NPM_RUNTIME_CLEAN_SOURCE_REQUIRED');
  const git = (cwd, args) => execFileSync('git', args, {cwd, encoding:'utf8', timeout:15000, stdio:['ignore','pipe','ignore']}).trim();
  const changed = () => git(directory, ['diff','--name-only','-z','HEAD']).split('\0').filter(Boolean).sort();
  need(git(directory,['rev-parse','HEAD']) === source, 'NPM_RUNTIME_CLEAN_SOURCE_REQUIRED');
  const paths = changed(), allowed = ['scripts/deploy/npm-desktop-runtime-release.cjs','scripts/deploy/scan-npm-runtime.py',
    'scripts/deploy/npm-publishing-client.cjs','scripts/deploy/npm-runtime-readiness.cjs','scripts/deploy/npm-package-release.cjs',
    'scripts/deploy/npm-runtime-contract.cjs','scripts/deploy/npm-desktop-runtime.schema.json',
    'scripts/deploy/github-package-release.cjs','scripts/deploy/scan-github-release.py',
    'scripts/deploy/github-package-contract.cjs','scripts/deploy/github-package-release.schema.json',
    'scripts/deploy/desktop-release-environment.schema.json','scripts/deploy/package-build-receipt.cjs',
    'scripts/deploy/package-native-build-receipt.schema.json','scripts/deploy/package-source-policy.cjs','scripts/deploy/inspect-shared-release-zip.py',
    'scripts/deploy/windows_electron_inspection.py','scripts/deploy/package-windows-publication-acceptance.cjs',
    'scripts/deploy/package-windows-publication-acceptance.schema.json','scripts/deploy/windows-build-output-custody.cjs',
    'scripts/deploy/package-cd-windows-native-input.cjs','packages/desktop-app/shared/desktop-environment.cjs',
    // Publication pair verification is operator tooling; fresh builds still require clean source in begin().
    'packages/desktop-app/scripts/package-commands.cjs',
    'scripts/deploy/public_technical_literal_provenance.py','scripts/deploy/public-technical-literal-provenance.json',
    'scripts/deploy/public_renderer_literal_provenance.py',
    'scripts/deploy/public-electron-windows-provenance.json','scripts/deploy/public-electron-windows-provenance.cjs','scripts/deploy/public_electron_windows_sources.py',
    'scripts/deploy/public_npm_provenance.py',
    'scripts/deploy/public_sdk_source_provenance.py','scripts/deploy/public-sdk-source-provenance.json',
    'scripts/deploy/public_vendor_provenance.py',
    'scripts/deploy/public_cloudflared_macos_provenance.py',
    'scripts/deploy/windows-release-inspector.cjs',
    'scripts/deploy/verify-native-elicitation.cjs',
    'scripts/deploy/pipeline-publication-source-admission.cjs','scripts/deploy/package-publication-owner.cjs',
    'scripts/deploy/package-receipt-files.cjs','scripts/deploy/pipeline-windows-private.cjs',
    'scripts/deploy/customer-controller-windows-custody.cjs','scripts/deploy/pipeline-resource-windows-occurrence.cjs',
    'packages/cli/src/control.cjs','scripts/deploy/cli-device-acceptance.cjs',
    'packages/pipeline-app/src/device-pipeline-local-execution.cjs',
    'packages/pipeline-app/src/device-pipeline-local-execution.schema.json',
    'packages/pipeline-app/src/device-pipeline-local-context.schema.json',
    'packages/pipeline-app/src/pipeline-cli-origin-acceptance.cjs','packages/pipeline-app/src/pipeline-cli-origin-acceptance.schema.json'];
  const held = new Map(), absent = [];
  function codeSnapshot(file) {
    files.canonical(file); const before = fs.lstatSync(file,{bigint:true});
    need(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n && before.size > 0n && before.size <= 1048576n &&
      (process.platform === 'win32' || !(before.mode & 0o022n)) && (typeof process.getuid !== 'function' || before.uid === BigInt(process.getuid())), 'NPM_RUNTIME_TOOLING_SOURCE');
    const fd = fs.openSync(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      need(stamp(before) === stamp(fs.fstatSync(fd,{bigint:true})), 'NPM_RUNTIME_TOOLING_SOURCE');
      const bytes = fs.readFileSync(fd);
      need(BigInt(bytes.length) === before.size && stamp(before) === stamp(fs.fstatSync(fd,{bigint:true})) &&
        stamp(before) === stamp(fs.lstatSync(file,{bigint:true})), 'NPM_RUNTIME_TOOLING_SOURCE');
      return {bytes,stamp:stamp(before)};
    } finally { fs.closeSync(fd); }
  }
  function assertWindowsCodeSources() {
    if (process.platform !== 'win32') return;
    // NTFS mode bits do not express write authority. Re-admit the exact source
    // set through existing native owner/ACL/identity/hash custody on every use.
    const names = [...held.keys()];
    const nativeBytes = require('./customer-controller-windows-custody.cjs').heldPublicWindowsBatch(names, 1048576);
    need(nativeBytes.length === names.length && nativeBytes.every((bytes, index) => bytes.equals(held.get(names[index]).bytes)), 'NPM_RUNTIME_TOOLING_SOURCE');
  }
  // Snapshot the explicit dependency closure as well as overrides. A new file
  // receives no authority from being untracked: only this reviewed schema may
  // extend an older artifact tree, with exact committed review bytes.
  const addedPath = 'scripts/deploy/desktop-release-environment.schema.json';
  const sourceHas = name => {
    try { execFileSync('git',['cat-file','-e',source+':'+name],{cwd:directory,timeout:15000,stdio:'ignore'}); return true; }
    catch { return false; }
  };
  const added = !sourceHas(addedPath) && fs.existsSync(path.join(directory,addedPath));
  need(paths.length <= allowed.length && paths.every(name => allowed.includes(name)), 'NPM_RUNTIME_CLEAN_SOURCE_REQUIRED');
  const overrides = new Set(paths.concat(added ? [addedPath] : []));
  const strictSource = () => need(!strict || !paths.length && !added && !git(directory,['status','--porcelain','--untracked-files=normal']), 'NPM_RUNTIME_CLEAN_SOURCE_REQUIRED');
  strictSource();
  let reviewed;
  if(overrides.size) {
    files.directory(reviewDirectory);
    const {repositoryIdentity} = require('../../packages/pipeline-app/src/device-pipeline-repository.cjs');
    need(repositoryIdentity(git(directory,['remote','get-url','origin'])) === repositoryIdentity(git(reviewDirectory,['remote','get-url','origin'])), 'NPM_RUNTIME_TOOLING_REPOSITORY');
    reviewed = staging ? git(reviewDirectory,['ls-remote','origin','refs/heads/dev-swarm']).split(/\s/)[0] : git(reviewDirectory,['rev-parse','refs/remotes/origin/master']);
    need(/^[a-f0-9]{40}$/.test(reviewed), 'NPM_RUNTIME_TOOLING_SOURCE');
    // Negotiate the selected review commit before a path read can trigger a
    // cold partial-clone lazy fetch. Fetch objects only; preserve HEAD and refs.
    execFileSync('git',['-c','maintenance.auto=false','-c','gc.auto=0','fetch','--no-auto-maintenance','--no-write-fetch-head','--no-tags','--no-recurse-submodules','--filter=blob:none','origin',reviewed],
      {cwd:directory,timeout:15000,stdio:'ignore'});
    if (!staging) execFileSync('git',['merge-base','--is-ancestor',source,reviewed],{cwd:directory,timeout:15000,stdio:'ignore'});
  }
  for(const name of allowed) {
    const file = path.join(directory,name), exists = fs.existsSync(file), original = sourceHas(name);
    if(!exists && !original && !overrides.has(name)) { absent.push(file); continue; }
    need(original || name === addedPath && overrides.has(name), 'NPM_RUNTIME_TOOLING_SOURCE');
    const current = codeSnapshot(file);
    const expected = execFileSync('git',['show',(overrides.has(name) ? reviewed : source)+':'+name],{cwd:directory,timeout:15000,maxBuffer:1024**2});
    need(current.bytes.equals(expected), 'NPM_RUNTIME_TOOLING_SOURCE');
    held.set(file,current);
  }
  assertWindowsCodeSources();
  if(overrides.size) console.log(JSON.stringify({phase:'publication-tooling-source',sourceCommit:source,toolingCommit:reviewed,files:[...overrides].sort()}));
  return () => {
    strictSource();
    need(git(directory,['rev-parse','HEAD']) === source && JSON.stringify(changed()) === JSON.stringify(paths) &&
      (!sourceHas(addedPath) && fs.existsSync(path.join(directory,addedPath))) === added, 'NPM_RUNTIME_CLEAN_SOURCE_REQUIRED');
    need(absent.every(file => !fs.existsSync(file)), 'NPM_RUNTIME_TOOLING_SOURCE');
    for(const [file,snapshot] of held) { const current = codeSnapshot(file); need(current.stamp === snapshot.stamp && current.bytes.equals(snapshot.bytes), 'NPM_RUNTIME_TOOLING_SOURCE'); }
    assertWindowsCodeSources();
  };
}
// Independent operators keep immutable source selections in their own fixed
// namespace. The legacy default remains unchanged for in-flight publications.
function selectedEnvironment() { const identity = builds.selectedEnvironment('desktop-app'); const cli = process.env.AGLIT_CLI_ENVIRONMENT; need(cli === undefined || cli === (identity?.environment || 'production'), 'NPM_RUNTIME_ENVIRONMENT_CONFLICT'); return identity; }
function buildStateFile() { selectedEnvironment(); return builds.stateFile(root, 'desktop-app'); }
function stagingDirectory() {
  const owner = process.env.AGLIT_CLI_STAGING_OWNER;
  need(owner === undefined || typeof owner === 'string' && /^[a-f0-9-]{36}$/.test(owner), 'NPM_RUNTIME_STAGING_OWNER');
  return path.join(os.homedir(), '.aglit-ai/pipelines/npm-cli-staging', ...(owner ? ['operators', owner] : []));
}
// This is the operator's real pre-build source snapshot, not a Pipeline grant.
// Keep it unchanged through native inspection and prerelease publication.
function selectStagingSource(owner) {
  need(typeof owner === 'string' && /^[a-f0-9-]{36}$/.test(owner) &&
    !process.env.AGLIT_PIPELINE_RUN_ID && !process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION, 'NPM_RUNTIME_STAGING_CONTEXT');
  const git = args => execFileSync('git',args,{cwd:root,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']}).trim();
  need(['git@github.com:Aglit-AI/monorepo.git','https://github.com/Aglit-AI/monorepo.git'].includes(git(['remote','get-url','origin'])), 'NPM_RUNTIME_STAGING_REPOSITORY');
  const source = git(['rev-parse','HEAD']), refs = () => git(['ls-remote','origin','refs/heads/dev-swarm','refs/heads/master']);
  const before = refs(), entries = new Map(before.split('\n').map(line => line.split(/\s+/).reverse()));
  const sourceRef = entries.get('refs/heads/dev-swarm') === source ? 'refs/heads/dev-swarm' : entries.get('refs/heads/master') === source ? 'refs/heads/master' : null;
  need(sourceRef && ['refs/heads/dev-swarm','refs/heads/master'].every(ref => /^[a-f0-9]{40}$/.test(entries.get(ref) || '')), 'NPM_RUNTIME_STAGING_PUSHED_SOURCE');
  git(['merge-base','--is-ancestor',entries.get('refs/heads/master'),source]);
  need(refs() === before, 'NPM_RUNTIME_STAGING_SOURCE_CHANGED');
  need(process.env.AGLIT_CLI_STAGING_OWNER === undefined || process.env.AGLIT_CLI_STAGING_OWNER === owner, 'NPM_RUNTIME_STAGING_OWNER');
  const directory = stagingDirectory();
  fs.mkdirSync(directory,{recursive:true,mode:0o700}); files.directory(directory,true);
  const value = {kind:'build-only-immutable-input-projection',owner,sourceCommit:source,canonicalAuthoringRoot:root,
    sourceRoot:path.join(directory,'source'),createdAtUnix:Date.now()/1000,
    nativeVersion:require('./package-release-version.cjs').packageVersion(root,'desktop-app',source,true),role:'operator-authorized-npm-staging',
    sourceTree:git(['rev-parse',source+'^{tree}']),masterAtSelection:entries.get('refs/heads/master'),sourceRef};
  files.exclusive(path.join(directory,'selection.json'),json(value));
  return {sourceCommit:source,sourceTree:value.sourceTree,selected:true,productionAccepted:false};
}
function stagingSelection(source) {
  const base = stagingDirectory();
  const file = path.join(base, ...(process.platform === 'win32' ? ['custody'] : []), 'selection.json');
  const held = files.read(file); need(held, 'NPM_RUNTIME_STAGING_SELECTION_REQUIRED');
  const value = JSON.parse(held.bytes);
  need(value?.kind === 'build-only-immutable-input-projection' && value.role === 'operator-authorized-npm-staging' &&
    value.sourceCommit === source && /^[a-f0-9]{40}$/.test(source) &&
    // Existing sealed selections retain the ref recorded before the branch rename.
    (value.sourceRef === undefined || ['refs/heads/dev-swarm','refs/heads/master','refs/heads/dev'].includes(value.sourceRef)) &&
    (value.sourceRef !== 'refs/heads/master' || value.masterAtSelection === source) &&
    typeof value.canonicalAuthoringRoot === 'string' && path.isAbsolute(value.canonicalAuthoringRoot) &&
    typeof value.owner === 'string' && /^[a-f0-9-]{36}$/.test(value.owner) &&
    (process.env.AGLIT_CLI_STAGING_OWNER === undefined || value.owner === process.env.AGLIT_CLI_STAGING_OWNER) &&
    Number.isFinite(value.createdAtUnix) && value.createdAtUnix * 1000 <= Date.now() &&
    Date.now() - value.createdAtUnix * 1000 <= 86400000, 'NPM_RUNTIME_STAGING_SELECTION_INVALID');
  const tree = execFileSync('git', ['rev-parse', source + '^{tree}'], {cwd:root,encoding:'utf8',timeout:10000}).trim();
  need(/^[a-f0-9]{40}$/.test(tree) && (value.sourceTree === undefined || value.sourceTree === tree), 'NPM_RUNTIME_STAGING_SELECTION_SOURCE');
  return {value, birthtimeMs: fs.lstatSync(file).birthtimeMs, assertUnchanged: token => files.unchanged(file, held, token), collectPrivateEvidence: token => files.collectPrivateAssertion(token, file, held)};
}
function stagingBuildSelection(source, built, held) {
  const selected = stagingSelection(source);
  need(selected.value.nativeVersion === built.version, 'NPM_RUNTIME_STAGING_SELECTION_VERSION');
  const directory = path.join(os.homedir(), '.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app');
  files.directory(directory, true);
  const names = built.platform === 'win' ? [path.basename(path.dirname(built.directory)).replace(/^github-build-/, '')] : fs.readdirSync(directory);
  need(names.length <= 65536, 'NPM_RUNTIME_STAGING_OPERATION_BUDGET');
  let found;
  for (const name of names) {
    if (!/^[a-f0-9-]{36}$/.test(name)) continue;
    const file = path.join(directory,name,'operation.json'), original = files.read(file);
    if (!original) continue;
    const operation = JSON.parse(original.bytes);
    if (operation.sourceRoot !== root || operation.source !== source || operation.selectedReceiptSha256 !== held.sha256) continue;
    need(!found && operation.kind === 'aglit-native-package-build-operation-v1' && operation.state === 'built' &&
      operation.packageName === 'desktop-app' && operation.platform === built.platform &&
      operation.selectedReceiptPublished === true && operation.builtReceiptSha256 === held.sha256 &&
      operation.plannedOutputs.outputDirectory === built.directory &&
      selected.value.createdAtUnix * 1000 <= Date.parse(operation.createdAt) && selected.birthtimeMs <= Date.parse(operation.createdAt), 'NPM_RUNTIME_STAGING_ORIGINAL_BUILD');
    found = {file, original};
  }
  need(found, 'NPM_RUNTIME_STAGING_ORIGINAL_BUILD');
  return {assertUnchanged(token) { selected.assertUnchanged(token); files.unchanged(found.file,found.original,token); }, collectPrivateEvidence(token) { selected.collectPrivateEvidence(token); files.collectPrivateAssertion(token,found.file,found.original); }};
}
async function original({publication = true, channel, acceptance} = {}) {
  need(typeof publication === 'boolean', 'NPM_RUNTIME_PREPARATION_MODE');
  const native = platform(); need(native, 'NPM_RUNTIME_NATIVE_PLATFORM');
  const file = buildStateFile(), held = files.read(file);
  need(held, 'NPM_RUNTIME_SELECTED_BUILD_REQUIRED');
  const built = JSON.parse(held.bytes); builds.validateBuild(built, 'desktop-app', native);
  need(same(built.aglitDesktopEnvironment, selectedEnvironment()), 'NPM_RUNTIME_SELECTED_ENVIRONMENT');
  const acceptanceContext = {packageName:'desktop-app',sourceRoot:root,source:built.source,version:built.version,channel,buildReceiptPath:file};
  const acceptedPolicy = native === 'win' && built.windowsSigningPolicy === 'unsigned-build-only'
    ? require('./package-windows-publication-acceptance.cjs').publicationPolicy(acceptance, acceptanceContext) : null;
  need(built.windowsSigningPolicy === 'signed' || native === 'win' && (built.windowsSigningPolicy === 'unsigned-user-accepted' || acceptedPolicy === 'unsigned-user-accepted'), 'NPM_RUNTIME_RELEASE_BUILD_REQUIRED');
  need(require('./package-release-version.cjs').packageVersion(root, 'desktop-app', built.source, built.continuous) === built.version, 'NPM_RUNTIME_SELECTED_VERSION');
  const staging = channel === 'staging';
  const authority = require('./pipeline-publication-source-admission.cjs');
  const supervised = staging && authority.hasPipelineContext();
  const live = supervised ? authority.supervisedStaging({root,packageName:'desktop-app',platform:native,source:built.source}) : undefined;
  const selected = staging && !supervised ? stagingBuildSelection(built.source,built,held) : undefined;
  const sourceUnchanged = capturePublicationSource(root, built.source, process.env.AGLIT_DEPLOY_CONFIG_ROOT || root, staging && !supervised, supervised);
  if (staging && !supervised) need(!process.env.AGLIT_PIPELINE_RUN_ID && !process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION, 'NPM_RUNTIME_STAGING_CONTEXT');
  const admission = staging && !supervised ? selected : require('./package-source-policy.cjs').publication(root, 'desktop-app', native, built.source, built);
  const sourceAdmission = live ?? admission ?? (!staging && publication ? require('./pipeline-publication-source-admission.cjs').admitPipelinePublication({root,packageName:'desktop-app',platform:native,source:built.source}) : undefined);
  const assert = () => {
    if (native === 'win' && staging && !supervised) {
      const proofs = [...new Set([admission, sourceAdmission])].filter(Boolean);
      files.withPrivateAssertionBatch(token => {
        files.collectPrivateAssertion(token, file, held);
        for (const proof of proofs) proof.collectPrivateEvidence(token);
        if (acceptedPolicy) require('./package-windows-publication-acceptance.cjs').collectPublicationEvidence(acceptance, acceptanceContext, token);
      }, token => {
        files.unchanged(file, held, token); sourceUnchanged();
        for (const proof of proofs) proof.assertUnchanged(token);
        if (acceptedPolicy) require('./package-windows-publication-acceptance.cjs').publicationPolicy(acceptance, acceptanceContext, token);
      });
    } else {
      files.unchanged(file, held); sourceUnchanged(); admission?.assertUnchanged(); sourceAdmission?.assertUnchanged();
      if (acceptedPolicy) require('./package-windows-publication-acceptance.cjs').publicationPolicy(acceptance, acceptanceContext);
    }
  };
  assert();
  // Re-inspection of retained bytes grants no publication authority.
  if (publication && (!staging || supervised)) release.latestSourceAdmission('desktop-app', native, built.source, sourceAdmission);
  // Project consent for inspection/publication without changing the immutable
  // original build receipt or the source-admission input.
  const pairedProduction = live?.pairedDesktop === true && built.aglitDesktopEnvironment === undefined;
  return {file, held, staging, pairedProduction, built: acceptedPolicy ? {...built, windowsSigningPolicy:acceptedPolicy} : built, admission:sourceAdmission, assert};
}
async function withOriginal(channel, options, action) {
  let acceptance, snapshot;
  try {
    const snapshots = require('./pipeline-release-snapshot.cjs');
    const binding = snapshots.publicationBindingFromEnvironment(process.env, root, platform());
    if (binding) need(channel === 'staging' && platform() === 'mac' && selectedEnvironment()?.environment === 'staging' &&
      require('./pipeline-publication-source-admission.cjs').hasPipelineContext(), 'NPM_RUNTIME_ISOLATED_STAGING_CONTEXT');
    if (platform() === 'win') {
      const file = buildStateFile(), held = files.read(file);
      need(held, 'NPM_RUNTIME_SELECTED_BUILD_REQUIRED');
      const built = JSON.parse(held.bytes);
      if (built.windowsSigningPolicy === 'unsigned-build-only') acceptance = await require('./package-windows-publication-acceptance.cjs').admit({
        packageName:'desktop-app',sourceRoot:root,source:built.source,version:built.version,channel,buildReceiptPath:file,
      });
    }
    const context = await original({...options,channel,acceptance});
    if (!binding) return await action(context);
    snapshot = await snapshots.openPipelinePublication(binding.context, binding.evidence, root);
    const assetDirectory = snapshot.assetsByScope.staging;
    need(assetDirectory && usesStagingBuildCustody(context), 'NPM_RUNTIME_ISOLATED_STAGING_ASSETS');
    const assert = () => { context.assert(); snapshot.assertUnchanged(); };
    assert();
    return await action({...context, assetDirectory, assert});
  } finally { try { acceptance?.close(); } finally { snapshot?.close(); } }
}
function payload(directory, relative, bytes) {
  const file = path.join(directory, relative); fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  fs.writeFileSync(file, bytes, {flag: 'wx', mode: 0o644});
  return {path: relative, size: bytes.length, sha256: sha(bytes)};
}
// The runtime is the AGPL-3.0-only core plus the ee/ team features (Aglit
// Enterprise License). npm versions are immutable: a package staged or published
// with the former label keeps it.
const runtimeLicense = '(AGPL-3.0-only AND LicenseRef-Aglit-Enterprise)', formerRuntimeLicense = 'UNLICENSED';
const retainedLicense = manifest => manifest?.license === formerRuntimeLicense ? formerRuntimeLicense : runtimeLicense;
// Chooses between the two known labels only; every other check of the staged manifest stays where it was.
function stagedLicense(directory) {
  try {
    const file = path.join(directory, 'package.json');
    const held = fs.lstatSync(file);
    return held.isFile() && held.size <= 65536 ? retainedLicense(JSON.parse(fs.readFileSync(file, 'utf8'))) : runtimeLicense;
  } catch { return runtimeLicense; }
}
function packageManifest(version, native, description, relative, extra = {}, license = runtimeLicense) {
  return {name: '@aglit-ai/cli', version, description, license, files: [relative], os: [contract.targetFor(native).os], cpu: [contract.targetFor(native).cpu], ...extra, publishConfig: {access: 'public'}};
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
function splitArchive(archive, runtime, directory, staging = false) {
  contract.platformKey(runtime.platform);
  const before = fs.lstatSync(archive, {bigint: true});
  need(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n && before.size > 0n && before.size <= 2147483648n, 'NPM_RUNTIME_ARCHIVE_REQUIRED');
  const descriptor = {kind: runtime.windowsSigningPolicy ? 'aglit-cli-desktop-runtime-v4' : 'aglit-cli-desktop-runtime-v3', ...runtime, chunks: []}, packages = [];
  if (contract.additionalTargets.includes(runtime.platform))
    descriptor.platform = runtime.platform === 'darwin-x64' ? 'mac' : 'linux';
  const fd = fs.openSync(archive, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  const digest = crypto.createHash('sha256'), digest512 = crypto.createHash('sha512'), buffer = Buffer.alloc(1024 ** 2); let position = 0;
  try {
    need(stamp(fs.fstatSync(fd, {bigint: true})) === stamp(before), 'NPM_RUNTIME_ARCHIVE_CHANGED');
    const partCount = Math.ceil(Number(before.size) / (64 * 1024 ** 2));
    const batchWindows = process.platform === 'win32';
    if (batchWindows) {
      const directories = [];
      for (let index = 0; index < partCount; index++) {
        const output = path.join(directory, 'part-' + String(index).padStart(2, '0'));
        directories.push(output, path.join(output, 'runtime'));
      }
      const output = path.join(directory, 'descriptor');
      directories.push(output, path.join(output, 'runtime'));
      require('./customer-controller-windows-custody.cjs').createPrivateWindowsDirectories(directories);
    }
    for (let index = 0; position < Number(before.size); index++) {
      need(index < 32, 'NPM_RUNTIME_PART_BUDGET');
      const suffix = String(index).padStart(2, '0'), version = contract.runtimeVersion(runtime.version, runtime.platform, staging ? runtime.sourceCommit : undefined, runtime.aglitDesktopEnvironment) + '.part-' + suffix;
      const output = path.join(directory, 'part-' + suffix);
      if (!batchWindows) { files.exclusiveDirectory(output); files.exclusiveDirectory(path.join(output, 'runtime')); }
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
  const output = path.join(directory, 'descriptor'); if (process.platform !== 'win32') files.exclusiveDirectory(output);
  const dependencies = Object.fromEntries(descriptor.chunks.map(part => [part.installName, 'npm:@aglit-ai/cli@' + part.version]));
  const version = contract.runtimeVersion(runtime.version, runtime.platform, staging ? runtime.sourceCommit : undefined, runtime.aglitDesktopEnvironment);
  const content = payload(output, 'runtime/desktop-runtime.json', Buffer.from(json(descriptor)));
  packages.push(savePackage(output, 'descriptor', packageManifest(version, runtime.platform, runtime.windowsSigningPolicy || runtime.platform.startsWith('linux-') ? 'Verified Aglit Desktop runtime' : 'Signed Aglit Desktop runtime', content.path, {...(runtime.aglitDesktopEnvironment ? {aglitDesktopEnvironment:runtime.aglitDesktopEnvironment} : {}), dependencies}), content));
  return {runtime: descriptor, packages};
}
function runtimeBase(context) {
  const base = path.join(os.homedir(), '.aglit-ai/pipelines/staging/npm-runtime-' + context.built.platform + (context.built.aglitDesktopEnvironment ? '-' + context.built.aglitDesktopEnvironment.environment : ''));
  // Preserve failed legacy staging plans; canonical runtime coordinates can be
  // promoted unchanged after approval, with native source and archive pins intact.
  return context.staging ? path.join(base,'staging-native-'+context.built.source.slice(0,12)) : base;
}
function selectedRuntimeVersion(context) {
  const {version, platform, source, aglitDesktopEnvironment} = context.built;
  return context.staging && !context.pairedProduction ? contract.stagingRuntimeVersion(version, platform, source, aglitDesktopEnvironment)
    : contract.runtimeVersion(version, platform, undefined, aglitDesktopEnvironment);
}
function usesStagingBuildCustody(context) {
  return context.staging && context.built.platform === platform() &&
    (context.built.aglitDesktopEnvironment?.environment === 'staging' ||
      context.built.platform === 'mac' && !context.pairedProduction && context.built.aglitDesktopEnvironment === undefined);
}
async function stagingBuildEvidence(context) {
  const built = context.built;
  need(usesStagingBuildCustody(context), 'NPM_RUNTIME_STAGING_BUILD_CUSTODY');
  const assets = [];
  for (const asset of built.assets) {
    const file = path.join(context.assetDirectory ?? built.directory, asset.name);
    const before = fs.lstatSync(file, {bigint: true});
    need(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n &&
      before.size === BigInt(asset.size), 'NPM_RUNTIME_SELECTED_ASSETS_CHANGED');
    const fd = fs.openSync(file, 'r');
    const sha256 = crypto.createHash('sha256'), sha512 = crypto.createHash('sha512');
    try {
      need(stamp(fs.fstatSync(fd, {bigint: true})) === stamp(before), 'NPM_RUNTIME_SELECTED_ASSETS_CHANGED');
      for await (const bytes of fs.createReadStream(file, {fd, autoClose: false})) {
        sha256.update(bytes); sha512.update(bytes);
      }
      need(stamp(fs.fstatSync(fd, {bigint: true})) === stamp(before) &&
        stamp(fs.lstatSync(file, {bigint: true})) === stamp(before) &&
        sha256.digest('hex') === asset.sha256, 'NPM_RUNTIME_SELECTED_ASSETS_CHANGED');
      assets.push({...asset, sha512: sha512.digest('base64')});
    } finally { fs.closeSync(fd); }
  }
  context.assert();
  const kind = built.platform === 'mac' ? contract.macStagingCustodyKind : contract.windowsStagingCustodyKind;
  return contract.runtimeEvidence({kind, package: 'desktop-app',
    platform: built.platform, version: built.version, sourceCommit: built.source, assets,
    ...(built.aglitDesktopEnvironment ? {aglitDesktopEnvironment: built.aglitDesktopEnvironment} : {}),
    ...(built.windowsSigningPolicy === 'unsigned-user-accepted' ? {windowsSigningPolicy: built.windowsSigningPolicy} : {})});
}
async function prepare(context, retainedOnly = false) {
  need(typeof retainedOnly === 'boolean', 'NPM_RUNTIME_PREPARATION_MODE');
  const useBuildEvidence = usesStagingBuildCustody(context);
  const assetDirectory = context.assetDirectory ?? context.built.directory;
  const base = runtimeBase(context);
  if (retainedOnly) files.directory(base, true); else await files.privateDirectory(base, true);
  const selected = path.join(base, context.built.version + '.json'), previous = files.read(selected);
  if (previous) {
    const plan = JSON.parse(previous.bytes);
    need(same(Object.keys(plan).sort(), Object.keys(require('./npm-runtime-plan.schema.json').properties).sort()), 'NPM_RUNTIME_RETAINED_FIELDS');
    need(plan.kind === 'aglit-npm-runtime-plan-v1' && plan.sourceCommit === context.built.source && plan.buildReceiptSha256 === context.held.sha256, 'NPM_RUNTIME_RETAINED_PLAN_DIFFERS');
    contract.descriptor(plan.runtime);
    const inspection = contract.runtimeEvidence(plan.inspection);
    need(context.staging && !context.pairedProduction || !contract.isStagingBuildCustody(inspection.kind), 'NPM_RUNTIME_STAGING_BUILD_CUSTODY');
    need(same(inspection.aglitDesktopEnvironment, context.built.aglitDesktopEnvironment) && same(plan.runtime.aglitDesktopEnvironment, context.built.aglitDesktopEnvironment), 'NPM_RUNTIME_RETAINED_ENVIRONMENT');
    need(inspection.package === 'desktop-app' && inspection.sourceCommit === plan.sourceCommit && inspection.version === context.built.version && inspection.platform === context.built.platform && (inspection.windowsSigningPolicy || 'signed') === context.built.windowsSigningPolicy && (plan.runtime.windowsSigningPolicy || 'signed') === context.built.windowsSigningPolicy && plan.runtime.sourceCommit === plan.sourceCommit && contract.descriptorPlatform(plan.runtime) === inspection.platform && plan.runtime.version === inspection.version, 'NPM_RUNTIME_RETAINED_INSPECTION');
    const zip = inspection.assets.find(item => item.name.endsWith('.zip'));
    need(zip && ['size', 'sha256', 'sha512'].every(key => plan.runtime.archive[key] === zip[key]), 'NPM_RUNTIME_RETAINED_ARCHIVE');
    need(plan.directory === path.join(base, context.built.version) && plan.packages?.length === plan.runtime.chunks.length + 1, 'NPM_RUNTIME_RETAINED_DIRECTORY');
    for (const [index, item] of plan.packages.entries()) {
      const role = index === plan.runtime.chunks.length ? 'descriptor' : 'part';
      need(same(Object.keys(item).sort(), ['directory', 'inputs', 'manifest', 'payloads', 'role']), 'NPM_RUNTIME_RETAINED_PACKAGE_FIELDS');
      need(item.role === role && item.directory === path.join(plan.directory, role === 'descriptor' ? role : 'part-' + String(index).padStart(2, '0')), 'NPM_RUNTIME_RETAINED_PACKAGE');
      const part = plan.runtime.chunks[index], bytes = role === 'descriptor' ? Buffer.from(json(plan.runtime)) : null;
      const expected = role === 'descriptor' ? {path: 'runtime/desktop-runtime.json', size: bytes.length, sha256: sha(bytes)} : {path: part.file, size: part.size, sha256: part.sha256};
      const manifest = role === 'descriptor' ? packageManifest(contract.descriptorVersion(plan.runtime), contract.descriptorPlatform(plan.runtime), plan.runtime.windowsSigningPolicy || plan.runtime.platform === 'linux' ? 'Verified Aglit Desktop runtime' : 'Signed Aglit Desktop runtime', expected.path, {...(plan.runtime.aglitDesktopEnvironment ? {aglitDesktopEnvironment:plan.runtime.aglitDesktopEnvironment} : {}), dependencies: Object.fromEntries(plan.runtime.chunks.map(item => [item.installName, 'npm:@aglit-ai/cli@' + item.version]))}, retainedLicense(item.manifest)) : packageManifest(part.version, contract.descriptorPlatform(plan.runtime), 'Aglit Desktop runtime archive part', expected.path, {}, retainedLicense(item.manifest));
      need(same(item.manifest, manifest) && same(item.payloads, [expected]) && same(Object.keys(item.inputs).sort(), ['package.json', expected.path].sort()), 'NPM_RUNTIME_RETAINED_CONTENT');
      unchangedPackage(item);
    }
    context.assert(); return {plan, file: selected, original: previous};
  }
  need(!retainedOnly, 'NPM_RUNTIME_CLEANUP_RETAINED_PLAN_REQUIRED');
  if (!useBuildEvidence) {
    need(same(await builds.assets(context.built.directory, context.built.version, 'desktop-app', context.built.platform, context.built.aglitDesktopEnvironment), context.built.assets), 'NPM_RUNTIME_SELECTED_ASSETS_CHANGED');
  }
  const directory = path.join(base, context.built.version);
  const zip = context.built.assets.find(asset => asset.name.endsWith('.zip'));
  require('./heavy-deploy-lease-disk-admission.cjs').inspect({mode: 'allocating', allowanceBytes: Math.max(2000000000, zip.size * 3), roots: [base, assetDirectory]});
  // Keep the original allocation readable until the archive has been staged.
  let created;
  try {
  const stage = inspection => {
    context.assert();
    const zip = inspection.assets.find(asset => asset.name.endsWith('.zip')); need(zip, 'NPM_RUNTIME_INSPECTED_ZIP_REQUIRED');
    files.exclusiveDirectory(directory); created = fs.lstatSync(directory, {bigint: true});
    need(same(inspection.aglitDesktopEnvironment, context.built.aglitDesktopEnvironment), 'NPM_RUNTIME_INSPECTED_ENVIRONMENT');
    const runtime = {...(inspection.aglitDesktopEnvironment ? {aglitDesktopEnvironment: inspection.aglitDesktopEnvironment} : {}), ...(inspection.windowsSigningPolicy ? {windowsSigningPolicy: inspection.windowsSigningPolicy} : {}), platform: inspection.platform, version: inspection.version, sourceCommit: inspection.sourceCommit, archive: {name: 'desktop.zip', size: zip.size, sha256: zip.sha256, sha512: zip.sha512}};
    const unscopedMacStaging = inspection.kind === contract.macStagingCustodyKind && inspection.aglitDesktopEnvironment === undefined;
    return {kind: 'aglit-npm-runtime-plan-v1', directory, sourceCommit: context.built.source, buildReceiptSha256: context.held.sha256, inspection, ...splitArchive(path.join(assetDirectory, zip.name), runtime, directory, unscopedMacStaging)};
  };
  const stageBuild = async () => stage(await stagingBuildEvidence(context));
  const plan = context.assetDirectory ? await stageBuild() : useBuildEvidence
    ? await require('./package-output-use.cjs').withRead(assetDirectory, 'npm-staging-publication-input', stageBuild)
    : release.inspect(context.built.directory, 'desktop-app', context.built.platform, context.built.version,
      context.built.source, context.built.windowsSigningPolicy, stage, context.built.aglitDesktopEnvironment);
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
async function scan(artifact, item) {
  const request = {kind: 'aglit-npm-runtime-inspection-v1', privacy: privacy.readPolicy(), manifest: item.manifest, payloads: item.payloads};
  const stdout = await new Promise((resolve, reject) => {
    let inputFailed = false;
    const child = execFile(process.platform === 'win32' ? 'python' : 'python3', [path.join(__dirname, 'scan-npm-runtime.py'), artifact], {encoding: 'utf8', timeout: 120000, maxBuffer: 65536, windowsHide: true}, (error, stdout, stderr) => {
      if (!error && !inputFailed) { resolve(stdout); return; }
      const reason = stderr?.match(/^npm runtime privacy rejected: ([a-z0-9-]{1,80})$/m)?.[1];
      if (reason) console.error(JSON.stringify({phase:'npm-runtime-package-inspection',reason}));
      reject(Error('NPM_RUNTIME_PACKAGE_PRIVACY'));
    });
    child.stdin.on('error', () => { inputFailed = true; });
    child.stdin.end(JSON.stringify(request));
  });
  const receipt = JSON.parse(stdout); need(receipt.name === item.manifest.name && receipt.version === item.manifest.version, 'NPM_RUNTIME_PACK_BINDING'); return receipt;
}
async function download(metadata, file) {
  const response = await fetch(metadata.dist.tarball, {redirect: 'error', signal: AbortSignal.timeout(180000)});
  need(response.ok && response.body, 'NPM_RUNTIME_DOWNLOAD');
  const fd = fs.openSync(file, 'wx', 0o600), hash = crypto.createHash('sha512'); let size = 0;
  try { for await (const bytes of response.body) { size += bytes.length; need(size <= 70 * 1024 ** 2, 'NPM_RUNTIME_DOWNLOAD_BUDGET'); hash.update(bytes); need(fs.writeSync(fd, bytes) === bytes.length, 'NPM_RUNTIME_DOWNLOAD_WRITE'); } fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  need('sha512-' + hash.digest('base64') === metadata.dist.integrity, 'NPM_RUNTIME_DOWNLOAD_INTEGRITY');
}
// When npm accepted each upload (this run's acknowledgement, or a retained
// accepted intent's write time). Lost-upload recovery measures from here.
const acceptedAt = new Map();
async function checkPublishedPackage(item, manifest, context, signal) {
  const value = await registry.manifest(item.version, signal);
  if (!value) return {item, manifest, unknown: true};
  need(value.dist.integrity === item.integrity, 'NPM_RUNTIME_PUBLIC_INTEGRITY');
  if (context.staging) {
    require('./npm-package-release.cjs').registryMetadata({versions: {[value.version]: value}}, manifest, {integrity: item.integrity}, null);
    if (!await registry.archiveAvailable(value, signal)) return {item, manifest};
  }
  return null;
}
function startPartReadbacks(context) {
  const controller = new AbortController(), pending = new Map(), active = new Set(), verified = new Set();
  let timer, failure;
  function pump() {
    clearTimeout(timer);
    if (controller.signal.aborted || failure) return;
    for (const [version, entry] of pending) {
      if (active.size >= 4) return;
      if (entry.due > Date.now()) continue;
      pending.delete(version);
      const read = (async () => {
        try {
          // Read-only and speculative: no custody recheck here. On Windows
          // Production that synchronous remote recheck took 42-54 s per read and
          // stalled the uploads, so early readback was off there (Eglit,
          // 2026-12-17). The mandatory readback asserts custody before it uses
          // these results, and qualification rechecks again.
          const waiting = await checkPublishedPackage(entry.item, entry.manifest, context, controller.signal);
          if (controller.signal.aborted) return;
          if (waiting) pending.set(version, {...entry, due: Date.now() + 15000});
          else verified.add(version);
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error.code === 'NPM_RUNTIME_REGISTRY_UNAVAILABLE') pending.set(version, {...entry, due: Date.now() + 15000});
          else failure ??= error;
        }
      })();
      active.add(read);
      void read.then(() => { active.delete(read); pump(); });
    }
    if (pending.size) timer = setTimeout(pump, Math.max(0, Math.min(...Array.from(pending.values(), entry => entry.due)) - Date.now()));
  }
  return {
    add(item, manifest) { pending.set(item.version, {item, manifest, due: Date.now()}); pump(); },
    stop(useResults = false) {
      clearTimeout(timer);
      controller.abort();
      if (useResults && failure) throw failure;
      // Speculative readbacks only supply completed proofs. The required
      // readback below checks every unfinished request again and owns its timeout.
      return new Set(verified);
    },
  };
}
async function waitPublishedPackages(packages, context, manifests, recoverLost, verified = new Set()) {
  need(Array.isArray(manifests) && manifests.length === packages.length && manifests.every((item,index) => item.version === packages[index].version), 'NPM_RUNTIME_PACK_BINDING');
  need(recoverLost === undefined || typeof recoverLost === 'function', 'NPM_RUNTIME_READBACK_MODE');
  const started = Date.now();
  let pending = packages.map((item, index) => ({item, manifest: manifests[index]})).filter(({item}) => !verified.has(item.version));
  if (context.staging) context.assert();
  // Same 15 min budget (60 polls of 15 s) as before; a re-upload of a lost
  // version gets its own full propagation window from its new acknowledgement.
  let deadline = started + 60 * 15000;
  const retried = new Set();
  for (let attempt = 0; ; attempt++) {
    if (!context.staging) context.assert();
    const waiting = [];
    let unavailable = 0;
    for (let offset = 0; offset < pending.length; offset += 4) {
      const batch = pending.slice(offset, offset + 4);
      const results = await Promise.allSettled(batch.map(({item, manifest}) => checkPublishedPackage(item, manifest, context)));
      for (const [index, result] of results.entries()) {
        if (result.status === 'rejected') {
          // A failed read proves neither availability nor a lost upload. Retry
          // only that Staging read within the existing propagation window.
          if (!context.staging || result.reason?.code !== 'NPM_RUNTIME_REGISTRY_UNAVAILABLE' ||
              Date.now() >= deadline) throw result.reason;
          waiting.push(batch[index]);
          unavailable++;
        } else if (result.value) waiting.push(result.value);
      }
    }
    if (context.staging && waiting.length && (attempt % 4 === 0 || unavailable)) {
      const missingManifests = waiting.filter(entry => entry.unknown).length;
      console.log(JSON.stringify({phase: 'npm-runtime-waiting', missingManifests,
        missingArchives: waiting.length - unavailable - missingManifests, unavailable,
        pendingVersions: waiting.map(entry => entry.item.version), elapsedMs: Date.now() - started}));
    }
    if (!waiting.length) {
      context.assert();
      console.log(JSON.stringify({phase:'npm-runtime-public-readback', packages:packages.length, attempts:attempt+1, elapsedMs:Date.now()-started}));
      return;
    }
    if (!context.staging) context.assert();
    // npm can acknowledge a publish with the exact integrity and never serve it
    // (5.0.22360 staging part-01, 2026-11-24). Observed propagation of accepted
    // versions is 1-10 min. A version npm still does not know 12 min after its
    // acceptance is uploaded again, once, in this run instead of failing the
    // step and waiting out the 30 min cross-run window. npm rejects a real
    // duplicate; that rejection leaves this readback waiting as before.
    if (recoverLost) for (const entry of waiting) {
      const version = entry.item.version, since = acceptedAt.get(version);
      if (!entry.unknown || retried.has(version) || since === undefined || Date.now() - since < LOST_IN_RUN_AFTER_MS) continue;
      retried.add(version);
      console.log(JSON.stringify({phase: 'npm-runtime-lost-upload', channel: context.staging ? 'staging' : 'production', version, acceptedMsAgo: Date.now() - since}));
      if (await recoverLost(version)) deadline = Math.max(deadline, Date.now() + 60 * 15000);
    }
    // Already verified immutable coordinates are checked again by final
    // qualification verification. Poll only versions still propagating here.
    pending = waiting.map(({item, manifest}) => ({item, manifest}));
    if (Date.now() >= deadline) {
      need(!unavailable, 'NPM_RUNTIME_REGISTRY_UNAVAILABLE');
      break;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(15000, deadline - Date.now())));
  }
  context.assert();
  throw Error('NPM_RUNTIME_ACCEPTED_AVAILABILITY_PENDING');
}
// npm public readback normally settles within 7-10 minutes of acceptance.
const LOST_UPLOAD_AFTER_MS = 30 * 60 * 1000;
const LOST_IN_RUN_AFTER_MS = 12 * 60 * 1000;
function readUploadIntent(item) {
  const file = path.join(item.directory, 'publication.json');
  const held = files.read(file);
  if (!held) return null;
  const value = JSON.parse(held.bytes);
  need(Object.keys(value).sort().join(',') === 'accepted,integrity,version' &&
    value.version === item.manifest.version && /^sha512-[A-Za-z0-9+/]{86}==$/.test(value.integrity) &&
    typeof value.accepted === 'boolean', 'NPM_RUNTIME_UPLOAD_UNCERTAIN');
  return {file, held, value};
}
async function preparePackage(item, context, lost = false) {
  need(typeof lost === 'boolean', 'NPM_RUNTIME_PREPARATION_MODE');
  const started = Date.now();
  unchangedPackage(item);
  // In-run recovery reads the accepted intent in Production too. Its republish
  // repeats pack and scan, and publishPackage requires the identical integrity.
  const upload = readUploadIntent(item);
  // The Mac Staging Verify workflow only reads back what Staging uploaded. A
  // missing or unaccepted intent (cleaned up in between) fails closed instead of
  // packing and uploading fresh; lost-upload recovery still needs the intent.
  const verifyOnly = context.staging && process.env.AGLIT_NPM_RUNTIME_STAGING_VERIFY === '1';
  if (verifyOnly)
    need(upload?.value.accepted === true, 'NPM_RUNTIME_VERIFY_UPLOAD_INTENT_REQUIRED');
  let republish = false;
  if (upload?.value.accepted) {
    files.unchanged(upload.file, upload.held);
    // The common Staging readback still checks the original integrity and every
    // public tarball. A missing download must not send this upload through pack.
    const {version, integrity} = upload.value;
    // npm can acknowledge a publish with the exact integrity and still never
    // serve the version (5.0.22360 staging part-01 on 2026-11-24: 404 and absent
    // from the package time list). Past the propagation window, a version npm
    // still does not know is uploaded again; npm refuses a real duplicate.
    // In-run recovery (lost) already waited out its own window in the readback.
    const acceptedMs = fs.statSync(upload.file).mtimeMs;
    // A queued Mac Verify can start after the cross-run window. Let the
    // mandatory readback handle missing versions there, so a duplicate (E409)
    // during recovery keeps polling instead of aborting before the first poll.
    const checkNow = lost || (!verifyOnly && Date.now() - acceptedMs >= LOST_UPLOAD_AFTER_MS);
    const observed = checkNow ? await registry.manifest(version) : null;
    if (observed) need(observed.dist.integrity === integrity, 'NPM_RUNTIME_PUBLIC_INTEGRITY');
    if (!checkNow || observed) {
      if (!acceptedAt.has(version)) acceptedAt.set(version, acceptedMs);
      return {existing: {version, integrity}};
    }
    console.log(JSON.stringify({phase: 'npm-runtime-lost-upload', version}));
    republish = true;
  }
  const config = path.join(item.directory, 'npmrc');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_|^node_auth_token$|^npm_token$/i.test(key)));
  const configStarted = Date.now();
  const previousConfig = files.read(config);
  if (previousConfig) files.replace(config, 'registry=https://registry.npmjs.org/\n', previousConfig);
  else files.exclusive(config, 'registry=https://registry.npmjs.org/\n');
  const configMs = Date.now() - configStarted;
  const options = {cwd: item.directory, env: {...env, NPM_CONFIG_USERCONFIG: config, NPM_CONFIG_FETCH_TIMEOUT: '1800000'}, timeout: 1800000};
  const metadata = await registry.manifest(item.manifest.version);
  if (metadata) {
    if (context.staging) require('./npm-package-release.cjs').registryMetadata({versions: {[metadata.version]: metadata}}, item.manifest, {integrity: metadata.dist.integrity}, null);
    const saved = path.join(item.directory, 'registry-source.tgz');
    if (!fs.existsSync(saved)) await download(metadata, saved);
    // A version published with the former label is checked against the label it carries.
    const published = metadata.license === formerRuntimeLicense && item.manifest.license !== formerRuntimeLicense ? {...item, manifest: {...item.manifest, license: formerRuntimeLicense}} : item;
    const receipt = await scan(saved, published); unchangedPackage(item); need(receipt.integrity === metadata.dist.integrity, 'NPM_RUNTIME_EXISTING_CONTENT_DIFFERS');
    return {existing: {version: metadata.version, integrity: metadata.dist.integrity}};
  }
  const packStarted = Date.now();
  const packed = JSON.parse(await npm.runAsync(packageRoot, ['pack', '.', '--ignore-scripts', '--json', '--logs-max=0', '--pack-destination', item.directory], {...options, timeout: 120000}));
  need(packed.length === 1 && /^[a-z0-9.-]+\.tgz$/.test(packed[0].filename), 'NPM_RUNTIME_PACK_INVENTORY');
  const packMs = Date.now() - packStarted;
  const scanStarted = Date.now();
  const receipt = await scan(path.join(item.directory, packed[0].filename), item);
  unchangedPackage(item);
  need(receipt.integrity === packed[0].integrity, 'NPM_RUNTIME_PACK_INTEGRITY');
  console.log(JSON.stringify({phase:'npm-runtime-package-prepared', version:item.manifest.version, elapsedMs:Date.now()-started, configMs, packMs, scanMs:Date.now()-scanStarted}));
  return {config, options, receipt, republish};
}
// Concurrent part uploads share one custody check instead of each running its
// own. Every caller still gets a check that starts after it asked: the checks
// are synchronous (18-34 s per part on the Windows runner, 2026-12-17), so
// requests made while one runs wait for the next, and no upload starts on an
// older one. A check waits up to 2 s for uploads finishing at about the same
// time to ask too; without that each check covered one or two uploads.
const CUSTODY_GATHER_MS = 2000;
function sharedCustody(context) {
  let waiting = [], scheduled = false;
  return () => new Promise((resolve, reject) => {
    waiting.push({resolve, reject});
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      const batch = waiting; waiting = []; scheduled = false;
      let failure;
      try { context.assert(); } catch (error) { failure = error; }
      for (const entry of batch) failure ? entry.reject(failure) : entry.resolve();
    }, CUSTODY_GATHER_MS);
  });
}
// npm can refuse a write to a package document that another write is saving
// (E409). Parts of one runtime are versions of one package, so concurrent
// uploads may meet it. The version was not created: upload the same bytes again.
const PUBLISH_CONFLICT_RETRIES = 3;
async function publishPackage(item, context, token, native, deferReadback = false, prepared, custody = () => context.assert()) {
  need(typeof deferReadback === 'boolean', 'NPM_RUNTIME_READBACK_MODE');
  need(typeof custody === 'function', 'NPM_RUNTIME_CUSTODY_MODE');
  const {existing, config, options, receipt, republish} = prepared ?? await preparePackage(item, context);
  const custodyStarted = Date.now();
  if (!context.staging || existing) await custody();
  unchangedPackage(item);
  if (existing) return existing;
  try {
    const intentFile = path.join(item.directory, 'publication.json');
    const upload = readUploadIntent(item);
    const held = upload?.held;
    const intentBytes = Buffer.from(json({version: item.manifest.version, integrity: receipt.integrity, accepted: false}));
    const previous = upload?.value;
    if (previous) {
      need(previous.integrity === receipt.integrity, 'NPM_RUNTIME_UPLOAD_UNCERTAIN');
      if (!previous.accepted) {
        const closedAttempts = require('./pipeline-publication-source-admission.cjs').assertClosedPublisherAttempts(context.admission);
        console.log(JSON.stringify({phase: 'npm-runtime-immutable-retry', version: item.manifest.version, closedAttempts}));
      }
    }
    if (!previous?.accepted || republish) {
      // A Mac Desktop update can replace the control connection between parts.
      // A failed check must not leave an unacknowledged upload on a remote runner.
      // Reserve the part exclusively before npm starts, even after a reconnect.
      const deferIntent = context.staging && native === 'mac';
      if (!previous && !deferIntent) files.exclusive(intentFile, intentBytes);
      await custody(); unchangedPackage(item);
      if (!previous && deferIntent) files.exclusive(intentFile, intentBytes);
      fs.appendFileSync(config, '//registry.npmjs.org/:_authToken=' + token + '\n');
      console.log(JSON.stringify({phase: 'npm-runtime-upload', version: item.manifest.version, role: item.role, custodyMs: Date.now()-custodyStarted}));
      // Pinned npm publishes directory bytes with the inspected pack integrity.
      // Publishing its tarball instead injects private _from/_resolved paths.
      // npm versions cannot be overwritten; retain the strict acknowledgement;
      // an ambiguous response still requires authoritative registry integrity.
      try {
        const npmStarted = Date.now();
        let output;
        for (let conflicts = 0; ; conflicts++) {
          try {
            output = await npm.runAsync(packageRoot, ['publish', '.', '--dry-run=false', '--ignore-scripts', '--access', 'public', '--registry=https://registry.npmjs.org/', '--tag', 'runtime-' + contract.platformKey(native) + '-staged', '--logs-max=0', '--json'], options);
            break;
          } catch (error) {
            // A lost-upload probe already has a matching accepted intent. On
            // conflict, go straight to the authoritative read below instead
            // of sending the same archive three more times during polling.
            if (context.staging && prepared?.lostUploadProbe && previous?.accepted && republish) throw error;
            if (error?.code !== 'E409' || conflicts >= PUBLISH_CONFLICT_RETRIES || await registry.manifest(item.manifest.version)) throw error;
            console.warn(JSON.stringify({phase: 'npm-runtime-publish-conflict', version: item.manifest.version, retry: conflicts + 1}));
            await new Promise(resolve => setTimeout(resolve, 3000 + Math.floor(Math.random() * 7000)));
            await custody(); unchangedPackage(item);
          }
        }
        // Pinned npm 11.21.1 emits one package-keyed JSON record after its
        // publish promise closes. Bind that acknowledgement to the inspected
        // tarball before retaining an accepted intent; zero exit alone is not it.
        const result = JSON.parse(output);
        need(result && typeof result === 'object' && !Array.isArray(result) && Object.keys(result).length === 1 && Object.hasOwn(result, item.manifest.name), 'NPM_RUNTIME_PUBLISH_ACKNOWLEDGEMENT');
        const acknowledged = result[item.manifest.name];
        need(acknowledged && acknowledged.id === item.manifest.name + '@' + item.manifest.version && acknowledged.name === item.manifest.name && acknowledged.version === item.manifest.version && acknowledged.integrity === receipt.integrity, 'NPM_RUNTIME_PUBLISH_ACKNOWLEDGEMENT');
        console.log(JSON.stringify({phase:'npm-runtime-npm-publish', version:item.manifest.version, elapsedMs:Date.now()-npmStarted}));
      } catch (error) {
        let observed;
        try { observed = await registry.manifest(item.manifest.version); }
        catch (readbackError) {
          console.warn(JSON.stringify({phase: 'npm-runtime-publish-readback-failed', version: item.manifest.version,
            publishReason: failureCode(error), readbackReason: failureCode(readbackError)}));
          throw error;
        }
        if (!observed) throw error;
        need(observed.dist.integrity === receipt.integrity, 'NPM_RUNTIME_PUBLIC_INTEGRITY');
        if (context.staging) require('./npm-package-release.cjs').registryMetadata({versions: {[observed.version]: observed}}, item.manifest, {integrity: receipt.integrity}, null);
      }
      const receiptStarted = Date.now();
      const accepted = Buffer.from(json({version: item.manifest.version, integrity: receipt.integrity, accepted: true}));
      if (process.platform === 'win32') {
        require('./customer-controller-windows-custody.cjs').replacePrivateWindowsReceipt(intentFile, held?.sha256 ?? sha(intentBytes), accepted);
      } else {
        const current = files.read(intentFile);
        need(current?.sha256 === (held?.sha256 ?? sha(intentBytes)), 'NPM_RUNTIME_UPLOAD_UNCERTAIN');
        files.replace(intentFile, accepted, current);
      }
      acceptedAt.set(item.manifest.version, Date.now());
      console.log(JSON.stringify({phase: 'npm-runtime-acknowledged', version: item.manifest.version, integrity: receipt.integrity, receiptMs:Date.now()-receiptStarted}));
    }
    const published = {version: item.manifest.version, integrity: receipt.integrity};
    if (!deferReadback) await waitPublishedPackages([published], context, [item.manifest]);
    if (!context.staging || !deferReadback) await custody();
    return published;
  } finally { fs.writeFileSync(config, 'registry=https://registry.npmjs.org/\n', {mode: 0o600}); }
}
// Paired Staging publishes its two Desktop identities from concurrent
// processes (packages/desktop-app/scripts/package-commands.cjs). Their registry
// writes still run one at a time on this host: a process holds this lock from
// its first upload through its qualification upload, and only the public
// readback of one identity overlaps the other identity's uploads.
let heldRegistryWrites = null;
async function acquireRegistryWrites() {
  if (process.env.AGLIT_NPM_RUNTIME_SERIAL_WRITES !== '1' || heldRegistryWrites) return;
  const directory = path.join(os.homedir(), '.aglit-ai/pipelines/staging');
  fs.mkdirSync(directory, {recursive: true, mode: 0o700});
  const file = path.join(directory, 'npm-runtime-registry-writes.lock'), started = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      try { fs.writeSync(fd, JSON.stringify({pid: process.pid, startedAt: new Date().toISOString()})); } finally { fs.closeSync(fd); }
      heldRegistryWrites = file;
      console.log(JSON.stringify({phase: 'npm-runtime-registry-writes-acquired', waitedMs: Date.now() - started}));
      return;
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
    let owner = null;
    try { owner = JSON.parse(fs.readFileSync(file, 'utf8')).pid; } catch {}
    let alive = Number.isInteger(owner) && owner > 0;
    if (alive) { try { process.kill(owner, 0); } catch (error) { alive = error.code === 'EPERM'; } }
    // Only a lock whose writer process is gone is stale; a live writer is waited for.
    if (!alive && Date.now() - fs.statSync(file).mtimeMs > 5000) { try { fs.unlinkSync(file); } catch {} continue; }
    need(Date.now() - started < 90 * 60000, 'NPM_RUNTIME_REGISTRY_WRITES_BUSY');
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
}
function releaseRegistryWrites() {
  const file = heldRegistryWrites; heldRegistryWrites = null;
  if (!file) return;
  try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.unlinkSync(file); } catch {}
}
async function publish(channel) {
  if (channel !== 'staging') contract.runtimeTag(platform(), channel, selectedEnvironment());
  try { return await withOriginal(channel, {}, context => publishOriginal(context, channel)); }
  finally { releaseRegistryWrites(); }
}
function runtimeQualification(plan, packages) {
  return contract.qualification({
    kind: 'aglit-npm-runtime-qualification-v1',
    runtimeVersion: contract.descriptorVersion(plan.runtime),
    platform: contract.descriptorPlatform(plan.runtime),
    ...(plan.runtime.aglitDesktopEnvironment ? {aglitDesktopEnvironment: plan.runtime.aglitDesktopEnvironment} : {}),
    sourceCommit: plan.sourceCommit,
    archive: plan.runtime.archive,
    packages: packages.map(({version, integrity}) => ({version, integrity})),
    inspection: plan.inspection,
  });
}
async function publishOriginal(context, channel) {
  const version = selectedRuntimeVersion(context);
  let existing;
  try { existing = await registry.qualifiedVersion(context.built.platform, version, {requireArchives: context.staging}); }
  catch (error) {
    const unresolved = ['NPM_RUNTIME_CHANNEL_UNAVAILABLE', 'NPM_RUNTIME_QUALIFICATION_UNAVAILABLE'].includes(error.message);
    // The retained plan still checks every accepted part's integrity.
    if (!unresolved && !(context.staging && error.message === 'NPM_RUNTIME_PART_UNAVAILABLE')) throw error;
  }
  if (existing) {
    need(channel === 'staging' && !context.pairedProduction || !existing.stagingBuildCustody, 'NPM_RUNTIME_STAGING_BUILD_CUSTODY');
    need(existing.sourceCommit === context.built.source && existing.archiveSha256 === context.built.assets.find(asset => asset.name.endsWith('.zip'))?.sha256, 'NPM_RUNTIME_EXISTING_QUALIFICATION_DIFFERS');
    const result = channel === 'staging' ? {...existing, channel} : await promote(context, channel, version);
    recordPublished(context, channel, result, false);
    const closed = await finalizePublished(context, version, undefined, undefined, true);
    if (closed) recordPublished(context, channel, result);
    return result;
  }
  const prepared = await prepare(context);
  const token = await publisherToken();
  await acquireRegistryWrites();
  const earlyReadbacks = startPartReadbacks(context);
  try { return await publishPrepared(context, channel, prepared, token, earlyReadbacks); }
  finally { earlyReadbacks.stop(); }
}
// Each part takes about 35 s to upload (custody check, npm publish, receipt),
// which kept the 19 Windows parts at about 11 min in a row (run 5959c89a,
// 2026-12-17). Up to four parts upload at once; preparation (pack and scan)
// stays one ahead of the free upload slots. With four slots one shared custody
// check covers about four uploads and overlaps the uploads before it (a dry run
// with Eglit's timings: 214 s for 18 uploads, against 596 s one at a time). The descriptor still waits for
// every part, and the first failure stops new uploads and lets the started
// ones close with their receipts before it is raised.
function publishConcurrency() {
  const value = process.env.AGLIT_NPM_RUNTIME_PUBLISH_CONCURRENCY;
  if (value === undefined || value === '') return 4;
  need(/^[1-4]$/.test(value), 'NPM_RUNTIME_PUBLISH_CONCURRENCY');
  return Number(value);
}
// The Mac Staging runner shares its volume with other build steps. A reserve
// interruption after npm starts can leave a remote publication unacknowledged.
// Sample after extraction, before packing. This only reduces simultaneous work.
// The native reserve monitor and publication custody checks remain authoritative.
function stagingUploadWidth(plan, context, requested) {
  if (!context.staging || context.pairedProduction || context.built.platform !== 'mac') return requested;
  const { RESERVE_BYTES, DEFAULT_ALLOWANCE_BYTES } = require('./heavy-deploy-lease-disk-admission.cjs');
  const disk = fs.statfsSync(plan.directory);
  const freeBytes = disk.bavail * disk.bsize;
  // Leave one normal build allowance for other writers. Budget one GB per
  // active pack/publish pair for temporary archives, npm cache and swap.
  const available = freeBytes - RESERVE_BYTES - DEFAULT_ALLOWANCE_BYTES;
  const width = Math.max(1, Math.min(requested, Math.floor(available / 1_000_000_000)));
  console.log(JSON.stringify({phase:'npm-runtime-staging-width',freeBytes,requested,width}));
  return width;
}
async function publishParts(plan, context, token, earlyReadbacks) {
  const published = new Array(plan.packages.length);
  const concurrency = stagingUploadWidth(plan, context, publishConcurrency()), custody = sharedCustody(context);
  const prepared = new Map(), uploads = new Set();
  let next = 0, failure;
  const prepare = index => {
    // Observe preparation failures immediately, then surface them in publish order.
    if (index < plan.packages.length && !prepared.has(index))
      prepared.set(index, preparePackage(plan.packages[index], context).then(value => ({value}), error => ({error})));
  };
  const upload = async (index, item) => {
    const result = await prepared.get(index);
    if (result.error) throw result.error;
    const accepted = await publishPackage(item, context, token, context.built.platform, true, result.value, custody);
    published[index] = accepted;
    // Read each accepted part back while the next ones upload (every platform;
    // speculative reads no longer recheck custody, see startPartReadbacks).
    earlyReadbacks.add(accepted, item.manifest);
  };
  const settle = async () => {
    const outcome = await Promise.race(uploads);
    if (outcome.error) failure ??= outcome.error;
  };
  try {
    // Start the first uploads together so they share their first custody check;
    // each later check then covers the uploads whose slots freed during the one before.
    for (let ahead = 0; ahead <= concurrency && ahead < plan.packages.length; ahead++) prepare(ahead);
    await Promise.all([...prepared.values()].slice(0, concurrency));
    for (; next < plan.packages.length && !failure; next++) {
      const item = plan.packages[next];
      // Parts upload together; the descriptor names every part, so it goes alone after them.
      const barrier = item.role !== 'part';
      while (uploads.size && (uploads.size >= concurrency || barrier) && !failure) await settle();
      if (failure) break;
      for (let ahead = next; ahead <= next + concurrency && ahead < plan.packages.length; ahead++) prepare(ahead);
      const running = upload(next, item).then(() => ({}), error => ({error}));
      const entry = running.then(outcome => { uploads.delete(entry); return outcome; });
      uploads.add(entry);
      if (barrier) await settle();
    }
    while (uploads.size) await settle();
    if (failure) throw failure;
  } finally {
    // Never leave preparation children or uploads behind when a write or custody check fails.
    await Promise.all(uploads);
    await Promise.all(prepared.values());
  }
  need(published.every(Boolean), 'NPM_RUNTIME_PUBLISH_INCOMPLETE');
  return published;
}
async function publishPrepared(context, channel, prepared, token, earlyReadbacks) {
  const plan = prepared.plan;
  const published = await publishParts(plan, context, token, earlyReadbacks);
  // Upload one accepted-but-never-served version again, once per run, with every
  // pack, scan, integrity and custody check of the original upload. A failed
  // retry is logged and the readback keeps waiting. Staging and Production share
  // it; Production's lost part would otherwise fail the approved step.
  const byVersion = new Map(plan.packages.map(item => [item.manifest.version, item]));
  const recoverLost = async version => {
    const item = byVersion.get(version);
    if (!item) return false;
    const ownLock = !heldRegistryWrites;
    let operation = 'registry-lock';
    try {
      if (ownLock) await acquireRegistryWrites();
      operation = 'prepare';
      const prepared = await preparePackage(item, context, true);
      if (prepared.existing) return false;
      operation = 'publish';
      await publishPackage(item, context, token, context.built.platform, true, {...prepared, lostUploadProbe: true});
      return true;
    } catch (error) {
      // A conflict with no readable manifest is not another acknowledgement.
      // Keep polling under the original Staging deadline and preserve the
      // pending result if it expires. A fresh accepted write still gets 15 min.
      if (context.staging && operation === 'publish' && ['EPUBLISHCONFLICT', 'E409'].includes(error?.code)) {
        console.warn(JSON.stringify({phase: 'npm-runtime-recovery-conflict', version, reason: error.code}));
        return false;
      }
      console.warn(JSON.stringify({phase: 'npm-runtime-lost-upload-retry-failed', version, operation,
        reason: failureCode(error), exitCode: error?.exitCode}));
      return operation === 'publish' && ['EPUBLISHCONFLICT', 'E409'].includes(error?.code);
    } finally { if (ownLock) releaseRegistryWrites(); }
  };
  // Staging can upload its qualification after the immutable uploads close.
  // Public readiness still requires the qualification and every original part.
  if (!context.staging) await waitPublishedPackages(published, context, plan.packages.map(item => item.manifest), recoverLost, earlyReadbacks.stop(true));
  const qualification = runtimeQualification(plan, published);
  const qdir = path.join(plan.directory, 'qualification');
  let qpackage;
  need(!(context.staging && process.env.AGLIT_NPM_RUNTIME_STAGING_VERIFY === '1') || fs.existsSync(qdir), 'NPM_RUNTIME_VERIFY_UPLOAD_INTENT_REQUIRED');
  if (fs.existsSync(qdir)) {
    const manifest = JSON.parse(fs.readFileSync(path.join(qdir, 'package.json'), 'utf8'));
    need(same(manifest.aglitRuntimeQualification, qualification), 'NPM_RUNTIME_QUALIFICATION_CHANGED');
    const bytes = Buffer.from(json(qualification));
    qpackage = {role: 'qualification', directory: qdir, manifest, payloads: [{path: 'runtime/release-inspection.json', size: bytes.length, sha256: sha(bytes)}], inputs: Object.fromEntries(['package.json', 'runtime/release-inspection.json'].map(name => [name, stamp(fs.lstatSync(path.join(qdir, name), {bigint: true}))]))};
  } else {
    files.exclusiveDirectory(qdir);
    // Match part and descriptor custody. A normal mkdir inherits the Windows
    // ACL, so the private-directory check defers the entire published tree.
    files.exclusiveDirectory(path.join(qdir, 'runtime'));
    const content = payload(qdir, 'runtime/release-inspection.json', Buffer.from(json(qualification)));
    const description = contract.isStagingBuildCustody(plan.inspection.kind) ?
      'Build-custody verified Aglit Desktop staging release' : 'Native-inspected Aglit Desktop npm release';
    qpackage = savePackage(qdir, 'qualification', packageManifest(qualification.runtimeVersion + '.qualification', contract.descriptorPlatform(plan.runtime), description, content.path, {aglitRuntimeQualification: qualification}), content);
  }
  const qualificationPackage = await publishPackage(qpackage, context, token, context.built.platform, context.staging);
  releaseRegistryWrites();
  // Mac Staging closes on npm's exact acknowledgement of every upload, so the
  // Staging CLI and Agle start while npm propagates. The Staging step's Verify
  // workflow (deploy:staging-verify) runs this same publication again: it skips
  // the accepted uploads and does the public readback, lost-upload recovery and
  // qualification below. Retained intents and the payload stay until then.
  if (context.staging && process.env.AGLIT_NPM_RUNTIME_STAGING_ACKNOWLEDGED_ONLY === '1') {
    context.assert(); files.unchanged(prepared.file, prepared.original);
    const result = {acknowledged: true, platform: context.built.platform, runtimeVersion: qualification.runtimeVersion, sourceCommit: context.built.source, channel};
    console.log(JSON.stringify({phase: 'npm-runtime-acknowledged-all', packages: published.length + 1, ...result}));
    return result;
  }
  // Staging's common readback also covers the qualification upload.
  byVersion.set(qpackage.manifest.version, qpackage);
  if (context.staging) await waitPublishedPackages([...published, qualificationPackage], context, [...plan.packages, qpackage].map(item => item.manifest), recoverLost, earlyReadbacks.stop(true));
  context.assert(); files.unchanged(prepared.file, prepared.original);
  const result = channel === 'staging' ? {...await registry.qualifiedVersion(context.built.platform, qualification.runtimeVersion), channel} : await promote(context, channel, qualification.runtimeVersion);
  recordPublished(context, channel, result);
  await finalizePublished(context, qualification.runtimeVersion, prepared, qpackage, false);
  console.log(JSON.stringify({phase: 'npm-runtime-published', ...result})); return result;
}
function recordPublished(context, channel, result, write = true) {
  need(typeof write === 'boolean', 'NPM_RUNTIME_PUBLISHED_EVIDENCE_MODE'); context.assert();
  const evidence = path.join(runtimeBase(context), context.built.version + '-published-' + channel + '.json');
  if (!fs.existsSync(path.dirname(evidence))) return;
  const previous = files.read(evidence);
  if (previous) need(same(JSON.parse(previous.bytes), result), 'NPM_RUNTIME_PUBLISHED_EVIDENCE_CHANGED');
  else if (write) files.exclusive(evidence, json(result));
}
function cleanupHash(file) {
  files.canonical(file); const before = fs.lstatSync(file, {bigint:true});
  need(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n && before.size <= 70n * 1024n ** 2n &&
    (typeof process.getuid !== 'function' || before.uid === BigInt(process.getuid())), 'NPM_RUNTIME_CLEANUP_FILE');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)), hash256 = crypto.createHash('sha256'), hash512 = crypto.createHash('sha512');
  try {
    need(stamp(fs.fstatSync(fd, {bigint:true})) === stamp(before), 'NPM_RUNTIME_CLEANUP_CHANGED');
    const buffer = Buffer.alloc(1024 ** 2); let size = 0, count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null))) { size += count; need(size <= Number(before.size), 'NPM_RUNTIME_CLEANUP_CHANGED'); hash256.update(buffer.subarray(0,count)); hash512.update(buffer.subarray(0,count)); }
    need(size === Number(before.size) && stamp(fs.fstatSync(fd, {bigint:true})) === stamp(before) && stamp(fs.lstatSync(file, {bigint:true})) === stamp(before), 'NPM_RUNTIME_CLEANUP_CHANGED');
    return {size, sha256:hash256.digest('hex'), integrity:'sha512-' + hash512.digest('base64')};
  } finally { fs.closeSync(fd); }
}
function assertNoStagingReaders(directory) {
  if (process.platform !== 'darwin') throw Error('NPM_RUNTIME_CLEANUP_NATIVE_READERS_UNAVAILABLE');
  const result = spawnSync('/usr/sbin/lsof', ['-nP','+D',directory,'-Fpn'], {encoding:'utf8',timeout:10000,maxBuffer:65536,stdio:['ignore','pipe','pipe']});
  need(!result.error && [0,1].includes(result.status) && !result.signal && !result.stdout?.trim() && !result.stderr?.trim(), 'NPM_RUNTIME_CLEANUP_NATIVE_READER');
}
async function finalizePublished(context, version, prepared, qpackage, retained) {
  let closed = !retained, assertPublisher = () => {};
  try {
    const base = runtimeBase(context), selected = path.join(base, context.built.version + '.json'), directory = path.join(base, context.built.version);
    if (retained) {
      // A built-source capability proves bytes, not a prior publisher's closure.
      // Obtain only the already supported original native Pipeline capability.
      const authority = require('./pipeline-publication-source-admission.cjs');
      const original = authority.isAdmittedPipelinePublication(context.admission, 'desktop-app', context.built.platform, context.built.source)
        ? context.admission : authority.admitPipelinePublication({root,packageName:'desktop-app',platform:context.built.platform,source:context.built.source});
      need(original, 'NPM_RUNTIME_CLEANUP_PUBLISHER_CLOSURE_UNAVAILABLE');
      assertPublisher = () => { closed = false; authority.assertClosedPublisherAttempts(original); original.assertUnchanged?.(); context.assert(); closed = true; };
      assertPublisher();
    }
    if (!fs.existsSync(directory)) { files.canonical(directory); return closed; }
    if (retained) {
      need(files.read(selected), 'NPM_RUNTIME_CLEANUP_RETAINED_PLAN_REQUIRED');
      // The private selected plan already exists. This branch may never allocate
      // staging or invoke native inspection in prepare(). Partial copies defer.
      prepared = await prepare(context, true);
    }
    need(prepared && prepared.file === selected && prepared.plan.directory === directory, 'NPM_RUNTIME_CLEANUP_RETAINED_SCOPE');
    const plan = prepared.plan;
    const publicQualification = await registry.manifest(version + '.qualification');
    need(publicQualification, 'NPM_RUNTIME_CLEANUP_QUALIFICATION_UNAVAILABLE');
    const proof = contract.qualification(publicQualification.aglitRuntimeQualification);
    // npm can reorder nested metadata. Reconstruct the original local payload
    // from its frozen plan and compare the public proof by value.
    const qualification = runtimeQualification(plan, proof.packages);
    need(proof.runtimeVersion === version && proof.sourceCommit === context.built.source && isDeepStrictEqual(proof, qualification), 'NPM_RUNTIME_CLEANUP_PUBLIC_SOURCE_DIFFERS');
    const description = contract.isStagingBuildCustody(proof.inspection.kind) ?
      'Build-custody verified Aglit Desktop staging release' : 'Native-inspected Aglit Desktop npm release';
    const qdir = path.join(directory,'qualification'), expectedManifest = packageManifest(version + '.qualification', context.built.platform, description, 'runtime/release-inspection.json', {aglitRuntimeQualification:qualification}, qpackage ? retainedLicense(qpackage.manifest) : stagedLicense(qdir));
    files.directory(qdir,true); files.directory(path.join(qdir,'runtime'),true);
    if (!qpackage) {
      const bytes = Buffer.from(json(qualification));
      qpackage = {directory:qdir,manifest:expectedManifest,payloads:[{path:'runtime/release-inspection.json',size:bytes.length,sha256:sha(bytes)}],inputs:Object.fromEntries(['package.json','runtime/release-inspection.json'].map(name=>[name,stamp(fs.lstatSync(path.join(qdir,name),{bigint:true}))]))};
    }
    need(qpackage.directory === qdir && same(qpackage.manifest,expectedManifest), 'NPM_RUNTIME_CLEANUP_QUALIFICATION_CHANGED');
    const packages = plan.packages.concat(qpackage);
    files.directory(directory,true);
    need(same(fs.readdirSync(directory).sort(),packages.map(item=>path.basename(item.directory)).sort()), 'NPM_RUNTIME_CLEANUP_UNKNOWN_OUTPUT');
    validateCleanup(packages,directory);
    const snapshotPaths = [directory,...packages.flatMap(item=>[item.directory,path.join(item.directory,'runtime'),...fs.readdirSync(item.directory).filter(name=>name!=='runtime').map(name=>path.join(item.directory,name)),path.join(item.directory,item.payloads[0].path)])];
    const snapshots = snapshotPaths.map(file=>({file,stamp:stamp(fs.lstatSync(file,{bigint:true}))}));
    for (const [index,item] of packages.entries()) {
      unchangedPackage(item); files.directory(item.directory,true);
      need(item.directory === path.join(directory,index < plan.runtime.chunks.length ? 'part-' + String(index).padStart(2,'0') : index === plan.runtime.chunks.length ? 'descriptor' : 'qualification'), 'NPM_RUNTIME_CLEANUP_PACKAGE_SCOPE');
      need(cleanupHash(path.join(item.directory,'package.json')).size <= 65536 && same(JSON.parse(fs.readFileSync(path.join(item.directory,'package.json'),'utf8')),item.manifest), 'NPM_RUNTIME_CLEANUP_MANIFEST_CHANGED');
      const publicPackage = await registry.manifest(item.manifest.version), expected = index === packages.length - 1 ? publicQualification.dist.integrity : proof.packages[index]?.integrity;
      need(publicPackage && publicPackage.dist.integrity === expected, 'NPM_RUNTIME_CLEANUP_PUBLIC_INTEGRITY');
      const content = cleanupHash(path.join(item.directory,item.payloads[0].path));
      need(content.size === item.payloads[0].size && content.sha256 === item.payloads[0].sha256, 'NPM_RUNTIME_CLEANUP_PAYLOAD_CHANGED');
      for (const name of fs.readdirSync(item.directory)) {
        const file = path.join(item.directory,name);
        if (name.endsWith('.tgz')) need(cleanupHash(file).integrity === expected, 'NPM_RUNTIME_CLEANUP_TARBALL_CHANGED');
        else if (name === 'npmrc') need(fs.readFileSync(file,'utf8') === 'registry=https://registry.npmjs.org/\n', 'NPM_RUNTIME_CLEANUP_PENDING_CREDENTIAL');
        else if (name === 'publication.json') { const intent = JSON.parse(files.read(file).bytes); need(Object.keys(intent).sort().join(',') === 'accepted,integrity,version' && typeof intent.accepted === 'boolean' && intent.version === item.manifest.version && intent.integrity === expected, 'NPM_RUNTIME_CLEANUP_INTENT_CHANGED'); }
      }
    }
    context.assert(); files.unchanged(prepared.file,prepared.original);
    if (retained || process.platform === 'darwin') assertNoStagingReaders(directory);
    for (const entry of snapshots) need(stamp(fs.lstatSync(entry.file,{bigint:true})) === entry.stamp, 'NPM_RUNTIME_CLEANUP_CHANGED');
    assertPublisher(); cleanup(packages,directory); return closed;
  } catch (error) {
    const reason = /^NPM_RUNTIME_[A-Z0-9_]+$/.test(error?.message) ? error.message : 'NPM_RUNTIME_CLEANUP_UNCONFIRMED';
    console.warn(JSON.stringify({phase: 'npm-runtime-cleanup-deferred', reason}));
    return closed;
  }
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
  need(!qualified.stagingBuildCustody, 'NPM_RUNTIME_STAGING_BUILD_CUSTODY');
  need(qualified.sourceCommit === context.built.source && qualified.archiveSha256 === context.built.assets.find(asset => asset.name.endsWith('.zip'))?.sha256, 'NPM_RUNTIME_PROMOTION_SOURCE_DIFFERS');
  const tag = contract.runtimeTag(context.built.platform, channel, context.built.aglitDesktopEnvironment), current = await registry.manifest(tag);
  if (current && current.version !== version) {
    const match = /^(\d+)\.(\d+)\.(\d+)-runtime\./.exec(current.version); need(match, 'NPM_RUNTIME_CHANNEL_IDENTITY');
    const before = match.slice(1).map(Number), next = context.built.version.split('.').map(Number), at = next.findIndex((value, index) => value !== before[index]);
    need(at >= 0 && next[at] > before[at], 'NPM_RUNTIME_SUPERSEDED');
  }
  context.assert();
  if (current?.version !== version) {
    const base = path.join(os.homedir(), '.aglit-ai/pipelines/staging/npm-runtime-' + context.built.platform + (context.built.aglitDesktopEnvironment ? '-' + context.built.aglitDesktopEnvironment.environment : '')); await files.privateDirectory(base, true);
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
function validateCleanup(packages, directory) {
  // Only redundant, fully published data copies are removed. The original signed
  // native output and private plan/inspection/qualification receipts are retained.
  // Each validation pass is synchronous. Check all private Windows directories
  // together, then confirm each identity again at use. Never reuse a proof
  // across registry I/O or between the initial scan and the deletion pass.
  const checked = new Map();
  if (process.platform === 'win32') {
    const paths = packages.flatMap(item => [item.directory, path.join(item.directory, 'runtime')]);
    for (const file of paths) {
      need(file.startsWith(directory + path.sep), 'NPM_RUNTIME_CLEANUP_SCOPE');
      files.directory(file);
      checked.set(file, stamp(fs.lstatSync(file, {bigint:true})));
    }
    require('./customer-controller-windows-custody.cjs').admitWindowsDirectoryBatch(paths, true);
  }
  const checkDirectory = file => {
    if (process.platform !== 'win32') return files.directory(file, true);
    files.directory(file);
    need(checked.get(file) === stamp(fs.lstatSync(file, {bigint:true})), 'NPM_RUNTIME_CLEANUP_CHANGED');
  };
  for (const item of packages) {
    unchangedPackage(item); checkDirectory(item.directory);
    need(item.directory.startsWith(directory + path.sep) && fs.realpathSync(item.directory) === item.directory, 'NPM_RUNTIME_CLEANUP_SCOPE');
    const allowed = new Set(['package.json', 'runtime', 'npmrc', 'registry-source.tgz', 'publication.json', 'aglit-ai-cli-' + item.manifest.version + '.tgz']);
    const entries = fs.readdirSync(item.directory); need(entries.every(name => allowed.has(name)), 'NPM_RUNTIME_CLEANUP_UNKNOWN_OUTPUT');
    const runtime = path.join(item.directory, 'runtime'); checkDirectory(runtime);
    need(same(fs.readdirSync(runtime), [path.basename(item.payloads[0].path)]), 'NPM_RUNTIME_CLEANUP_PAYLOAD');
    for (const file of [path.join(runtime, path.basename(item.payloads[0].path)), ...entries.filter(name => name !== 'runtime').map(name => path.join(item.directory, name))]) {
      const stat = fs.lstatSync(file); need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && (typeof process.getuid !== 'function' || stat.uid === process.getuid()) && fs.realpathSync(file) === file, 'NPM_RUNTIME_CLEANUP_FILE');
    }
  }
}
function cleanup(packages, directory) {
  validateCleanup(packages,directory);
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
    const result = channel === 'staging' ? {...await registry.qualifiedVersion(context.built.platform, selectedRuntimeVersion(context), {requireArchives: true}), channel} : await registry.ready(context.built.platform, channel, context.built.aglitDesktopEnvironment);
    need(!context.pairedProduction || !result.stagingBuildCustody, 'NPM_RUNTIME_STAGING_BUILD_CUSTODY');
    need(result.sourceCommit === context.built.source && result.version === context.built.version, 'NPM_RUNTIME_PUBLIC_SOURCE_DIFFERS');
    const zip = context.built.assets.find(asset => asset.name.endsWith('.zip')); need(result.archiveSha256 === zip?.sha256, 'NPM_RUNTIME_PUBLIC_ARCHIVE_DIFFERS');
    context.assert(); return result;
  });
}
async function preflight(channel = 'stable') {
  return withOriginal(channel, {}, context => {
    const zip = context.built.assets.find(asset => asset.name.endsWith('.zip'));
    npm.entry(packageRoot); context.assert();
    require('./heavy-deploy-lease-disk-admission.cjs').inspect({mode: 'allocating', allowanceBytes: Math.max(2000000000, zip.size * 3), roots: [context.assetDirectory ?? context.built.directory, path.join(os.homedir(), '.aglit-ai/pipelines/staging')]});
    return {platform: context.built.platform, version: context.built.version, sourceCommit: context.built.source, buildReceiptSha256: context.held.sha256, archiveSha256: zip.sha256, nativeInspection: usesStagingBuildCustody(context) ? 'one-off-audit' : 'required-during-prepare', published: false};
  });
}
module.exports = {splitArchive, prepare, publish, verify, preflight, publisherReady, capturePublicationSource, stagingSelection, selectStagingSource};
if (require.main === module) {
  const args = process.argv.slice(2).filter(value => value !== '--');
  (async () => {
    if (args.length === 3 && args[0] === '--select-staging-source' && args[1] === '--owner') console.log(JSON.stringify(selectStagingSource(args[2])));
    else if (args.length === 1 && args[0] === '--publisher-ready') console.log(JSON.stringify(await publisherReady()));
    else if (['--preflight','--prepare','--audit'].includes(args[0]) && (args.length === 1 || args.length === 3 && args[1] === '--channel' && ['canary','stable','staging'].includes(args[2]))) {
      const channel = args[2] ?? 'stable';
      if (args[0] === '--preflight') console.log(JSON.stringify(await preflight(channel)));
      else if (args[0] === '--audit') console.log(JSON.stringify(await withOriginal(channel, {publication: false}, context => {
        need(!context.assetDirectory, 'NPM_RUNTIME_ISOLATED_STAGING_AUDIT_UNAVAILABLE');
        context.assert();
        return release.inspect(context.built.directory, 'desktop-app', context.built.platform, context.built.version,
          context.built.source, context.built.windowsSigningPolicy, receipt => {
            context.assert();
            return receipt;
          }, context.built.aglitDesktopEnvironment);
      })));
      else { const prepared = await withOriginal(channel, {publication: false}, prepare); console.log(JSON.stringify({prepared: true, file: prepared.file, published: false})); }
    }
    else if (args.length === 3 && ['--publish', '--verify'].includes(args[0]) && args[1] === '--channel' && ['canary', 'stable', 'staging'].includes(args[2])) console.log(JSON.stringify(await (args[0] === '--publish' ? publish(args[2]) : verify(args[2]))));
    else throw Error('Use --publisher-ready, --preflight|--prepare|--audit [--channel canary|stable|staging], or --publish|--verify --channel canary|stable|staging');
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}
