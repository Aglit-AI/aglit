'use strict';
// Preserve selector provenance before native allocation. Completed Mac builds
// remove obsolete outputs within the same package and environment.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const files = require('./package-receipt-files.cjs');
const { assetNames, fields, environmentSchema } = require('./github-package-contract.cjs');
const buildSchema = require('./package-native-build-receipt.schema.json');
const sourcePolicy = ['darwin','win32'].includes(process.platform)?require('./package-source-policy.cjs'):null;
const { need, hash } = files;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function identity(packageName, platform) { need(['desktop-app', 'host-app'].includes(packageName) && ['mac', 'win'].includes(platform), 'Exact native package identity required'); }
function selectedEnvironment(packageName) {
  const name=process.env.AGLIT_DESKTOP_ENVIRONMENT;
  if(name===undefined)return undefined;
  need(packageName==='desktop-app','Scoped identity requires Desktop');
  const value=require('../../packages/desktop-app/shared/desktop-environment.cjs').descriptor(name);
  need(fields(value,environmentSchema),'Exact source Desktop environment required');return value;
}
function stateFile(sourceRoot,packageName) {
  const environment=selectedEnvironment(packageName);
  return path.join(sourceRoot,'.deploy-state',packageName+(environment?'-'+environment.environment:'')+'-package.json');
}
function sourceHead(root) {
  const probe = args => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'diff.autoRefreshIndex=false', '-c', 'credential.interactive=false', ...args], { cwd: root, encoding: 'utf8', timeout: 10000, maxBuffer: 1048576, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }).trim();
  const head = probe(['rev-parse', 'HEAD']);
  need(probe(['status', '--porcelain=v1', '--untracked-files=no']) === '', 'Package source changed; tracked files must remain clean');
  need(probe(['rev-parse', 'HEAD']) === head, 'Package source changed during inspection');
  return head;
}
function plannedOutputs(root, packageName, platform, suffix, allocation) {
  if (allocation) { need(allocation.sourceRoot === root && allocation.packageName === packageName && allocation.platform === platform && allocation.outputSuffix === suffix, 'Original package allocation differs'); return allocation.outputs; }
  identity(packageName, platform); files.canonical(root); need(UUID.test(suffix), 'Reserved native package output identity required');
  const workspace = path.join(root, 'release', 'github-build-' + suffix);
  const customerOutput = packageName === 'host-app' ? path.join(root, 'release', 'customer-' + suffix) : null;
  return { workspace, outputDirectory: packageName === 'host-app' && platform === 'win' ? customerOutput : path.join(workspace, 'artifacts'), customerOutput, controllerOutput: packageName === 'host-app' ? path.join(root, 'packages/host-app/.build/customer-controller-' + suffix) : null };
}
function buildAssetNames(version, platform, packageName, environment, includeInstaller) {
  const names = assetNames(version, platform, packageName, environment);
  return platform === 'mac' && environment?.environment === 'staging' && !includeInstaller ? names.slice(1) : names;
}
function validateBuild(built, packageName, platform) {
  identity(packageName, platform);
  need(built && typeof built === 'object' && !Array.isArray(built) && Object.keys(built).filter(key=>key!=='aglitDesktopEnvironment').sort().join(',') === 'assets,continuous,directory,platform,source,version,windowsSigningPolicy' && (built.aglitDesktopEnvironment===undefined||packageName==='desktop-app'&&fields(built.aglitDesktopEnvironment,environmentSchema)) && built.platform === platform && /^[a-f0-9]{40}$/.test(built.source) && /^\d+\.\d+\.\d+$/.test(built.version) && typeof built.continuous === 'boolean' && buildSchema.properties.windowsSigningPolicy.enum.includes(built.windowsSigningPolicy) && (platform === 'win' || built.windowsSigningPolicy === 'signed') && typeof built.directory === 'string' && path.isAbsolute(built.directory) && path.normalize(built.directory) === built.directory && Array.isArray(built.assets), 'Exact native package build receipt required');
  const names = buildAssetNames(built.version, platform, packageName, built.aglitDesktopEnvironment, built.assets.length === 3);
  need(built.assets.length === names.length && built.assets.every((row, i) => row && Object.keys(row).sort().join(',') === 'name,sha256,size' && row.name === names[i] && Number.isSafeInteger(row.size) && row.size > 0 && /^[a-f0-9]{64}$/.test(row.sha256)), 'Exact native package asset receipt required');
}
function validatePreviousBuild(built, packageName, platform) {
  try { validateBuild(built, packageName, platform); return; }
  catch (error) {
    if (packageName !== 'desktop-app' || platform !== 'mac' || built?.assets?.length !== 3) throw error;
  }
  // Retained selectors can predate the Desktop Mac ZIP-only contract. Preserve
  // their exact bytes for custody; this compatibility is never used to publish.
  validateBuild({ ...built, assets: built.assets.slice(1) }, packageName, platform);
  const installer = built.assets[0];
  need(installer && Object.keys(installer).sort().join(',') === 'name,sha256,size' &&
    installer.name === built.assets[1].name.replace(/\.zip$/, '.dmg') &&
    Number.isSafeInteger(installer.size) && installer.size > 0 &&
    /^[a-f0-9]{64}$/.test(installer.sha256), 'Exact previous native package installer receipt required');
}
async function assets(directory, version, packageName, platform, environment=selectedEnvironment(packageName)) {
  identity(packageName, platform);
  const includeInstaller = platform === 'mac' && environment?.environment === 'staging' &&
    fs.existsSync(path.join(directory, assetNames(version, platform, packageName, environment)[0]));
  const held = await files.holdAssets(directory, buildAssetNames(version, platform, packageName, environment, includeInstaller), (packageName === 'host-app' ? 32 : 8) * 1024 ** 3);
  try { return held.assets; } finally { held.close(); }
}
function assertBuildReservation(reference, packageName, platform, sourceRoot, source, resourceJobId) {
  identity(packageName, platform);
  need(reference && Object.keys(reference).sort().join(',') === 'evidence,id,sha256' && UUID.test(reference.id) && /^[a-f0-9]{64}$/.test(reference.sha256), 'Original package build reservation required');
  files.canonical(reference.evidence); files.directory(path.dirname(reference.evidence), true); files.directory(path.dirname(path.dirname(reference.evidence)), true);
  const original = files.read(reference.evidence);
  need(original && original.sha256 === reference.sha256, 'Original package build reservation changed');
  const record = JSON.parse(original.bytes);
  need(JSON.stringify(record.aglitDesktopEnvironment)===JSON.stringify(selectedEnvironment(packageName)),'Reserved Desktop environment changed');
  need(record.kind === 'aglit-native-package-build-operation-v1' && record.version === 1 && record.id === reference.id && record.packageName === packageName && record.platform === platform && record.sourceRoot === sourceRoot && record.source === source && record.state === 'building' && record.resourceJobId === (resourceJobId ?? null) && (record.outputSuffix === (resourceJobId ?? record.id) || record.outputLifecycleVersion === 1) && UUID.test(record.outputSuffix), 'Package build reservation differs from selected producer');
  need(path.basename(reference.evidence) === 'operation.json' && path.basename(path.dirname(reference.evidence)) === reference.id && path.basename(path.dirname(path.dirname(reference.evidence))) === '.package-operations-' + packageName, 'Original private package operation capsule required');
  const allocation = record.outputLifecycleVersion === 1 ? require('./package-output-allocation.cjs').original(path.dirname(reference.evidence), record.allocationSha256) : null;
  need(record.outputSuffix === (resourceJobId ?? record.id) || allocation?.slot && allocation.outputSuffix === record.outputSuffix,'Original slot suffix differs');
  const outputs = plannedOutputs(sourceRoot, packageName, platform, record.outputSuffix, allocation);
  need(JSON.stringify(record.plannedOutputs) === JSON.stringify(outputs), 'Package build output reservation changed');
  return { outputSuffix: record.outputSuffix, outputs, allocation, ...(record.aglitDesktopEnvironment?{aglitDesktopEnvironment:record.aglitDesktopEnvironment}:{}) };
}
async function begin(options) {
  const { packageName, platform, sourceRoot, source, version, stateFile, home = os.homedir(), selectReceipt = true } = options;
  need(typeof selectReceipt === 'boolean', 'Original receipt selection policy required');
  identity(packageName, platform);
  const environment=selectedEnvironment(packageName);
  need(/^[a-f0-9]{40}$/.test(source) && /^\d+\.\d+\.\d+$/.test(version), 'Native package operation source required');
  files.directory(sourceRoot); files.directory(home);
  need(stateFile === module.exports.stateFile(sourceRoot,packageName) && sourceHead(sourceRoot) === source, 'Original selected package source required');
  files.canonical(stateFile); const previous = files.read(stateFile);
  if (previous) validatePreviousBuild(JSON.parse(previous.bytes), packageName, platform);
  const resourceJobId = process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
  need(resourceJobId === undefined || UUID.test(resourceJobId), 'Original Pipeline resource job identity required');
  const sourceAdmission = sourcePolicy?.buildAdmission(sourceRoot, packageName, platform) ?? null;
  const id = crypto.randomUUID();let outputSuffix = resourceJobId ?? id;
  const releaseRoot = path.join(home, '.aglit-ai', 'pipelines', 'release-artifacts');
  files.canonical(releaseRoot); fs.mkdirSync(releaseRoot, { recursive: true }); files.directory(releaseRoot);
  const root = path.join(releaseRoot, '.package-operations-' + packageName); await files.privateDirectory(root);
  const inventory = fs.opendirSync(root); let entries = 0;
  try { while (inventory.readSync() !== null) need(++entries <= 65536, 'Package operation metadata inventory budget reached; preserve original evidence'); } finally { inventory.closeSync(); }
  const capsule = path.join(root, id); files.exclusiveDirectory(capsule);
  const allocation = platform === 'mac' ? require('./package-output-allocation.cjs').plan({sourceRoot,packageName,platform,id,outputSuffix,capsule,home}) : null;
  try {
  if(allocation?.slot)outputSuffix=allocation.outputSuffix;
  const outputs = plannedOutputs(sourceRoot,packageName,platform,outputSuffix,allocation);
  for (const output of Object.values(outputs).filter(Boolean)) { files.canonical(output); if (allocation?.version !== 2 && !allocation?.slot) need(!fs.existsSync(output), 'Reserved package output already exists; preserve original build'); }
  const allocationSha256 = allocation ? files.hash(JSON.stringify(allocation)+'\n') : null;
  if (allocation) files.exclusive(path.join(capsule,'allocation.json'),JSON.stringify(allocation)+'\n');
  if (previous) files.exclusive(path.join(capsule, 'previous-package-receipt.json'), previous.bytes);
  const file = path.join(capsule, 'operation.json');
  let record = { kind: 'aglit-native-package-build-operation-v1', version: 1, id, action: 'build', packageName, platform, sourceRoot, source, ...(environment?{aglitDesktopEnvironment:environment}:{}), marketingVersion: version, stateFile, resourceJobId: resourceJobId ?? null, outputSuffix, plannedOutputs: outputs, createdAt: new Date().toISOString(), owner: { pid: process.pid, parentPid: process.ppid, platform: process.platform }, previousReceiptSha256: previous?.sha256 || null, state: 'building', selectReceipt, ...(sourceAdmission ? {sourceAdmission} : {}), ...(allocation ? {outputLifecycleVersion:1,allocationSha256} : {}) };
  files.exclusive(file, `${JSON.stringify(record)}\n`);
  if (allocation || sourceAdmission || platform === 'win') files.exclusive(path.join(capsule,'original-operation.json'), `${JSON.stringify(record)}\n`);
  const windowsOutput = platform === 'win' ? require('./windows-build-output-custody.cjs').begin({capsule,record,originalOperation:files.read(path.join(capsule,'original-operation.json'))}) : null;
  let expected = files.read(file), closed = false, published = false, archived = false, completedBytes;
  const reservation = { id, evidence: file, sha256: expected.sha256 };
  if (windowsOutput) require('./windows-build-output-custody.cjs').bindReservation(windowsOutput,reservation);
  function update(fields) { const next = { ...record, ...fields }; files.replace(file, `${JSON.stringify(next)}\n`, expected); record = next; expected = files.read(file); }
  return {
    evidence: file, reservation, plannedOutputs: outputs,
    async publish(built) {
      need(!closed && !published, 'Original pending package build required'); validateBuild(built, packageName, platform);
      need(JSON.stringify(built.aglitDesktopEnvironment)===JSON.stringify(environment),'Completed Desktop environment changed');
      need(built.source === source && built.version === version && built.directory === outputs.outputDirectory, 'Completed package build identity changed');
      const names = buildAssetNames(version, platform, packageName, environment, built.assets.length === 3);
      const held = await files.holdAssets(built.directory, names, (packageName === 'host-app' ? 32 : 8) * 1024 ** 3);
      try {
        need(JSON.stringify(held.assets) === JSON.stringify(built.assets), 'Completed package bytes differ from build receipt');
        const bytes = Buffer.from(`${JSON.stringify(built)}\n`);
        files.exclusive(path.join(capsule, 'built-package-receipt.json'), bytes); archived = true; completedBytes = bytes;
        if (!selectReceipt) { need(sourceHead(sourceRoot)===source,'Package source changed; preserve original build'); held.assertUnchanged(); update({state:'built',builtReceiptSha256:hash(bytes),selectedReceiptPublished:false}); return; }
        update({ state: 'selecting', builtReceiptSha256: hash(bytes) });
        files.canonical(path.dirname(stateFile));
        if (process.platform === 'win32') await files.privateDirectory(path.dirname(stateFile));
        else { fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 }); files.directory(path.dirname(stateFile)); }
        files.replace(stateFile, bytes, previous, () => { need(sourceHead(sourceRoot) === source, 'Package source changed; preserve prior selected build'); held.assertUnchanged(); }, () => { published = true; });
        update({ selectedReceiptSha256: hash(bytes), selectedReceiptPublished: true, state: 'built' });
      } finally { held.close(); }
    },
    async finish(success) {
      need(!closed && typeof success === 'boolean' && (!success || published || !selectReceipt && archived), 'Original unfinished package build required');
      update({ state: success ? 'built' : 'build-attention', selectedReceiptPublished: published, finishedAt: new Date().toISOString(), nativeDescendantClosureVerified: false }); closed = true;
      try {
      if (success && published && sourceAdmission) sourcePolicy.selectBuild({sourceRoot, packageName, capsule, record, builtBytes:completedBytes});
      if (success && allocation) {
        try {
          const removed = require('./package-output-allocation.cjs').retireSuperseded(allocation);
          if (removed) console.warn('[PackageOutput] Removed '+removed+' obsolete Mac build outputs.');
        } catch (error) {
          console.warn('[PackageOutput] Cleanup deferred: '+String(error.message).slice(0,200));
        }
      }
      if (allocation) {
        try { require('./package-output-allocation.cjs').retireBuildTools(allocation); }
        catch { console.warn('[PackageOutput] Temporary build tools retained; original native closure or pinned bytes unavailable.'); }
      }
      if (success && windowsOutput) {
        try { return await require('./windows-build-output-custody.cjs').seal(windowsOutput,{record,operation:expected,builtBytes:completedBytes}); }
        catch { console.warn('[PackageOutput] Original Windows build result is complete; native asset witness deferred with all outputs preserved.'); return {disposition:'preserved',sourceRetirementAuthorized:false,nativeDescendantClosureVerified:false}; }
      }
      } finally {
      if (allocation?.slot) {
        try { const c=require('./package-output-lifecycle.cjs').frozenContext(capsule,sourceRoot);const held=files.read(path.join(c.execution,'root.json')),native=held&&JSON.parse(held.bytes);if(native?.state==='closed'&&native.nativeRecordedProcessGroupsClosedVerified===true&&native.nativeDescendantClosureVerified===false&&require('./package-output-lifecycle.cjs').inspectGroups(c).closed)require('./package-output-slots.cjs').release(allocation); } catch { /* Unknown native outcome keeps its fixed slot reserved. */ }
      }
      }

    },
  };
  } catch(error) {
    if(allocation?.slot)try{require('./package-output-slots.cjs').release(allocation);}catch{/* Preserve only an unknown changed claim. */}
    throw error;
  }
}
module.exports = { selectedEnvironment, stateFile, begin, assets, validateBuild, plannedOutputs, assertBuildReservation, sourceHead };
