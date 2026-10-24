#!/usr/bin/env node
'use strict';
// Guest-local maintenance: preserve the immutable owner, publisher and serving generation.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const crypto = require('node:crypto'), {execFileSync} = require('node:child_process');
const {digestPath} = require('./pipeline-artifacts.cjs');
const {verifyRuntimeArtifacts} = require('./pipeline-controller-artifacts.cjs');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const canonical = '/Applications/Aglit AI.app';
const service = 'electron/runtime-generation-supervisor.js';
const maintenanceRoot = '/Applications/.aglit-deploys/controller-maintenance';
const maintenanceOperation = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function maintenancePayloads(root = maintenanceRoot) {
  let directory;
  try { directory = fs.lstatSync(root, {bigint:true}); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = fs.lstatSync(path.dirname(root), {bigint:true});
    if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== BigInt(process.getuid()) || parent.mode & 0o022n || fs.realpathSync(path.dirname(root)) !== path.dirname(root)) throw Error('Canonical original maintenance parent required');
    return [];
  }
  if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== BigInt(process.getuid()) || directory.mode & 0o022n || fs.realpathSync(root) !== root) throw Error('Original owned maintenance storage required');
  const operations = fs.readdirSync(root);
  if (operations.length > 1024) throw Error('Maintenance namespace inspection bound exceeded');
  const payloads = [];
  for (const id of operations) {
    const operation = path.join(root,id), stat = fs.lstatSync(operation,{bigint:true});
    if (!maintenanceOperation.test(id) || !stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== BigInt(process.getuid()) || stat.mode & 0o077n || fs.realpathSync(operation) !== operation) throw Error('Unknown original maintenance operation requires reconciliation');
    const names = fs.readdirSync(operation);
    if (names.length > 64 || names.some(name => !['previous.app','Aglit AI.app','candidate.app','maintenance-receipt.json'].includes(name) && !/^adoption-attempt-[a-f0-9-]{36}\.json$/.test(name))) throw Error('Unknown maintenance operation content protected');
    for (const name of names) {
      const file = path.join(operation,name), current = fs.lstatSync(file,{bigint:true});
      if (current.isSymbolicLink() || current.uid !== BigInt(process.getuid()) || current.mode & 0o022n || fs.realpathSync(file) !== file) throw Error('Unknown or aliased maintenance entry protected');
      if (name.endsWith('.app')) {
        if (!current.isDirectory()) throw Error('Unknown maintenance payload type protected');
        payloads.push({operationId:id,path:file});
      } else if (!current.isFile() || current.nlink !== 1n || current.size > 65536n) throw Error('Unknown bounded maintenance control protected');
    }
    const after = fs.lstatSync(operation,{bigint:true});
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.birthtimeNs !== stat.birthtimeNs || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs || JSON.stringify(fs.readdirSync(operation)) !== JSON.stringify(names)) throw Error('Original maintenance operation changed during admission');
  }
  const after = fs.lstatSync(root,{bigint:true});
  if (after.dev !== directory.dev || after.ino !== directory.ino || after.birthtimeNs !== directory.birthtimeNs || after.mtimeNs !== directory.mtimeNs || after.ctimeNs !== directory.ctimeNs || JSON.stringify(fs.readdirSync(root)) !== JSON.stringify(operations)) throw Error('Original maintenance namespace changed during admission');
  return payloads;
}
function admitMaintenanceStorage(mode, operationId, {root = maintenanceRoot, retire = retireCompletedMaintenance} = {}) {
  if (!['install','resume'].includes(mode)) throw Error('Exact maintenance allocation mode required');
  // This invokes only the receipt-backed namespace, under its original flock.
  // Unknown/active/resumable copies are preserved by the collector and counted.
  retire();
  const payloads = maintenancePayloads(root);
  if (mode === 'resume') {
    if (!maintenanceOperation.test(operationId || '') || !payloads.some(row => row.operationId === operationId && path.basename(row.path) === 'previous.app')) throw Error('Exact original retained maintenance operation required');
    return {existingPayloads:payloads.length,newPayloadSlots:0};
  }
  // A fresh install transiently owns its clone and the renamed canonical app.
  // Reserve both slots before mkdir/clone. Never allocate past two, including
  // original operations with another UUID or another recognized App filename.
  if (payloads.length + 2 > 2) {
    const error = Error('Controller maintenance payload pool is full; preserve original custody and reconcile verified terminal copies before a new install');
    error.code = 'AGLIT_CONTROLLER_MAINTENANCE_CAPACITY';
    throw error;
  }
  return {existingPayloads:0,newPayloadSlots:2};
}
function retireCompletedMaintenance() {
  const helper = path.join(__dirname,'managed-macos-deploy-retention.py');
  const before = fs.lstatSync(helper,{bigint:true});
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== BigInt(process.getuid()) || before.nlink !== 1n || before.mode & 0o022n || before.size < 1n || before.size > 2n*1024n**2n || fs.realpathSync(helper) !== helper) throw Error('Same-source maintenance retention helper unavailable');
  const bytes = fs.readFileSync(helper);
  execFileSync('/usr/bin/python3',[helper,'--deploy-root','/Applications/.aglit-deploys','--keep','0','--include-retired-artifacts','--maintenance-only','--apply'],{stdio:'pipe',timeout:180000,maxBuffer:1024*1024});
  const after = fs.lstatSync(helper,{bigint:true});
  if (after.dev !== before.dev || after.ino !== before.ino || after.birthtimeNs !== before.birthtimeNs || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs || !fs.readFileSync(helper).equals(bytes)) throw Error('Original maintenance retention helper changed during admission');
}

function manifest(app) {
  const roots = ['Contents/Resources/app.asar.unpacked', 'Contents/Resources/app']
    .flatMap(relative => [path.join(app, relative), path.join(app, relative, 'dist-electron/desktop-app')])
    .filter(root => fs.existsSync(path.join(root, 'build-info.json')) && fs.existsSync(path.join(root, service)));
  if (roots.length !== 1) throw Error('Ambiguous controller runtime');
  return {root: roots[0], info: JSON.parse(fs.readFileSync(path.join(roots[0], 'build-info.json')))};
}
function validate(input) {
  const keys = ['mode','artifactDirectory','receiptSha256','deviceId','guestDns','physicalHost','identityFingerprint','ownerPid','activeGenerationId','loadedFingerprint','baselineRevision','controllerRevision','vmSlug'];
  if (input?.mode === 'resume') keys.push('operationId');
  if (!input || Object.keys(input).length !== keys.length || Object.keys(input).some(key => !keys.includes(key))) throw Error('Unknown or missing maintenance input');
  if (!['inspect','install','resume'].includes(input.mode) || process.platform !== 'darwin') throw Error('Unsupported maintenance mode/platform');
  if (input.mode === 'resume' && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(input.operationId)) throw Error('Exact existing maintenance operation required');
  for (const key of ['receiptSha256','identityFingerprint','loadedFingerprint']) if (!/^[a-f0-9]{64}$/.test(input[key])) throw Error('Invalid identity digest');
  for (const key of ['baselineRevision','controllerRevision']) if (!/^[a-f0-9]{40}$/.test(input[key])) throw Error('Exact revision required');
  if (!/^[a-f0-9]{16}$/.test(input.deviceId) || !Number.isSafeInteger(input.ownerPid) || input.ownerPid <= 0 || !/^[a-zA-Z0-9_-]+$/.test(input.activeGenerationId) || !/^[a-zA-Z0-9_-]+$/.test(input.vmSlug)) throw Error('Invalid target identity');
  if (!path.isAbsolute(input.artifactDirectory) || /[\r\n]/.test(input.artifactDirectory)) throw Error('Absolute artifact path required');
  // A registered Tart guest has no independent Pipeline runner registration.
  // Its operator carries only the original non-secret device binding, retaining
  // transport/physicalHost/vmName; the managed private key below binds the guest.
  const configPath = process.env.AGLIT_PIPELINE_RUNNER_CONFIG || path.join(os.homedir(), '.aglit-ai/pipeline/config.json');
  if (!path.isAbsolute(configPath)) throw Error('Absolute original registration path required');
  const configStat = fs.lstatSync(configPath);
  if (!configStat.isFile() || configStat.isSymbolicLink() || configStat.uid !== process.getuid() || configStat.mode & 0o077 || configStat.size < 1 || configStat.size > 65536 || fs.realpathSync(configPath) !== configPath) throw Error('Private original device registration required');
  const configBytes = fs.readFileSync(configPath);
  const config = JSON.parse(configBytes);
  const assertRegistration = () => {
    const current = fs.lstatSync(configPath);
    if (!current.isFile() || current.isSymbolicLink() || current.dev !== configStat.dev || current.ino !== configStat.ino || current.uid !== configStat.uid || current.mode !== configStat.mode || current.size !== configStat.size || current.mtimeMs !== configStat.mtimeMs || current.ctimeMs !== configStat.ctimeMs || !fs.readFileSync(configPath).equals(configBytes)) throw Error('Original device registration changed');
  };
  assertRegistration();
  const directory = fs.realpathSync(input.artifactDirectory);
  const receiptBytes = fs.readFileSync(path.join(directory, 'receipt.json'));
  if (hash(receiptBytes) !== input.receiptSha256) throw Error('Sealed receipt mismatch');
  const receipt = JSON.parse(receiptBytes);
  const app = path.join(directory, 'Aglit AI.app');
  const installed = receipt.version === 3;
  if (installed) {
    const baseline = require('./pipeline-installed-controller-baseline.cjs');
    baseline.parseInstalledService(receipt);
    const reference = receipt.installedBaseline;
    if (!reference || Object.keys(reference).sort().join(',') !== 'admission,file,sha256' || !/^[a-f0-9]{64}$/.test(reference.sha256)) throw Error('Original installed admission reference required');
    const admission = require('./pipeline-installed-controller-baseline.cjs').parse(reference.admission);
    if (admission.deviceId !== input.deviceId || admission.identityFingerprint !== input.identityFingerprint || admission.owner.pid !== input.ownerPid || admission.activeGenerationId !== input.activeGenerationId || admission.source !== input.baselineRevision || admission.fingerprint !== input.loadedFingerprint || admission.registration.file !== configPath || admission.registration.sha256 !== hash(configBytes) || receipt.controllerAdmission?.version !== 2 || receipt.controllerAdmission.source !== input.controllerRevision || receipt.controllerAdmission.parentReceiptDigest !== receipt.controllerReceiptDigest) throw Error('Installed baseline provenance differs from original registration/owner');
    const registry = baseline.canonicalRegistration(configPath,admission.registry.source), target = baseline.registeredDevice(registry,input.deviceId,input.identityFingerprint);
    if (target.rolloutHostDns !== input.physicalHost || target.vmName !== input.vmSlug || target.dns !== input.guestDns || JSON.stringify(registry.registry) !== JSON.stringify(admission.registry)) throw Error('Original canonical physical/VM assignment changed');
  } else {
    const target = config.devices?.[input.deviceId];
    const bindingMatches = target && target.physicalHost === input.physicalHost && target.vmName === input.vmSlug &&
      (target.transport === 'local' && target.guestDns === input.guestDns ||
        target.transport === 'tart' && input.guestDns === null && target.guestDns == null);
    if (!bindingMatches) throw Error('Registered original guest binding mismatch');
  }
  if ((!installed && receipt.version !== 2) || receipt.kind !== 'controller-service' || receipt.sourceApp !== app || receipt.baselineRevision !== input.baselineRevision || receipt.controllerRevision !== input.controllerRevision || receipt.baselineFingerprint !== input.loadedFingerprint || receipt.service?.path !== service || !Array.isArray(receipt.retainedArtifacts)) throw Error('Controller receipt identity mismatch');
  if (digestPath(app) !== receipt.digest) throw Error('Sealed app digest mismatch');
  execFileSync('/usr/bin/codesign', ['--verify','--deep','--strict','--test-requirement','=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',app], {stdio:'pipe',timeout:30000});
  const candidate = manifest(app);
  if (candidate.info.fingerprint !== receipt.fingerprint || candidate.info.gitCommit !== input.baselineRevision) throw Error('Manifest mismatch');
  const retained = candidate.info.files.filter(record => record.path !== service);
  if (JSON.stringify(retained) !== JSON.stringify(receipt.retainedArtifacts)) throw Error('Retained manifest changed');
  verifyRuntimeArtifacts(app,[...retained, receipt.service]);
  assertRegistration();
  return {receipt,app,assertRegistration,installed};
}
function runtimeIdentity(inventory) {
  return JSON.stringify(inventory.generations.map(g => ({id:g.id,pid:g.pid,live:g.live,status:g.status,gitCommit:g.gitCommit})).sort((a,b)=>a.id.localeCompare(b.id)));
}
function publisherIdentity(status) {
  // Older enrolled shells publish through their retained runtime. Absence is a
  // concrete state, not permission to omit or restart an unknown publisher.
  if (status.persistentPublisher === null) return null;
  const publisher = status.persistentPublisher;
  if (!publisher || !Number.isSafeInteger(publisher.pid) || publisher.pid <= 0 || publisher.alive !== true) throw Error('Known native publisher state required');
  return publisher.pid;
}
function tunnelIdentity(status) {
  // Registered local/Tart guests can have no supervisor-owned connector. A
  // configured public alias alone does not identify a native tunnel process.
  const tunnel = status.cloudflareTunnel;
  if (!tunnel || typeof tunnel !== 'object' || Array.isArray(tunnel) ||
      typeof tunnel.startupInFlight !== 'boolean' ||
      !(tunnel.publicAliasUrl === null || typeof tunnel.publicAliasUrl === 'string')) throw Error('Known native tunnel state required');
  if (tunnel.pid === null && tunnel.processAlive === false && tunnel.startupInFlight === false) return null;
  if (!Number.isSafeInteger(tunnel.pid) || tunnel.pid <= 0 || tunnel.processAlive !== true) throw Error('Known native tunnel state required');
  return tunnel.pid;
}
function preservedRuntime(before, after, startedAt) {
  if (before.inventory.generations.length !== after.inventory.generations.length) return false;
  return before.inventory.generations.every(prior => {
    const current = after.inventory.generations.find(g => g.id === prior.id);
    if (!current) return false;
    if (runtimeIdentity({generations:[prior]}) === runtimeIdentity({generations:[current]})) return true;
    const retired = after.status.generations?.[prior.id];
    // Only the ordinary supervisor's completed retirement may change a retained
    // draining owner. A missing process, failed cleanup or new generation is not proof.
    return prior.id !== before.inventory.activeGenerationId && prior.status === 'draining' && prior.live === true &&
      current.status === 'stopped' && current.live === false && current.pid === null &&
      (current.gitCommit === prior.gitCommit || current.gitCommit === null) && retired?.retirementPending === false &&
      Number.isSafeInteger(retired.retirementVerifiedAt) && retired.retirementVerifiedAt >= startedAt;
  });
}
async function maintain(input) {
  const artifact = validate(input); // All inputs and signatures checked before any side effect.
  const installedBaseline = artifact.installed ? require('./pipeline-installed-controller-baseline.cjs') : null;
  let installedReference;
  if (installedBaseline) {
    const reference = artifact.receipt.installedBaseline;
    const original = installedReference = input.mode === 'resume' ? installedBaseline.readInstalledBaselineReference({file:reference.file,sha256:reference.sha256}) : await installedBaseline.readInstalledBaseline({file:reference.file,sha256:reference.sha256});
    if (JSON.stringify(original.admission) !== JSON.stringify(reference.admission)) throw Error('Original installed admission differs from sealed artifact');
  }
  let installed = false, adoptionStarted = false, attemptFile, previous;
  const userData = path.join(os.homedir(), 'Library/Application Support/Aglit AI');
  const key = crypto.createPublicKey(fs.readFileSync(path.join(userData, 'app-rsa-key.pem'))).export({type:'spki',format:'der'});
  if (hash(key) !== input.identityFingerprint) throw Error('Managed key binding changed');
  const sdk = JSON.parse(fs.readFileSync(path.join(userData, 'ipc/sdk-ipc.json')));
  const origin = new URL(sdk.httpBaseUrl);
  if (origin.protocol !== 'http:' || !['localhost','127.0.0.1','[::1]'].includes(origin.hostname) || !sdk.token) throw Error('Authenticated loopback required');
  const call = async (action, body) => {
    const response = await fetch(new URL('/__aglit/deploy/'+action, origin), {method:body?'POST':'GET',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json','Connection':'close'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(body?90000:15000)});
    if (!response.ok) {
      let detail = '';
      try { const value = await response.json(); const message = value?.message || value?.error; if (typeof message === 'string') detail = message.slice(0,1600); } catch {}
      const error = Error('Native '+action+' refused: '+response.status+(detail?' ('+detail+')':''));
      error.native = {action,status:response.status,message:detail};
      throw error;
    }
    return response.json();
  };
  const check = async () => {
    artifact.assertRegistration();
    if (installedReference?.assertReferenceUnchanged) installedReference.assertReferenceUnchanged();
    const inventory = await call('inventory'), status = (await call('status')).supervisor;
    const retainedDraining = inventory.generations.some(g => g.status === 'draining' && g.live === true);
    // Generic inventory calls retained draining work "active". Native handoff
    // still checks the actual mutation/recovery/reaper flags twice and the exact
    // instance layout; admitting this observation does not certify global idle.
    if (inventory.deviceId !== input.deviceId || inventory.supervisorPid !== input.ownerPid || inventory.activeGenerationId !== input.activeGenerationId || inventory.untrackedRuntimeCount !== 0 ||
      !['idle','active'].includes(inventory.operationState) || inventory.operationState === 'active' && !retainedDraining || inventory.generations.some(g=>g.status === 'starting') ||
      status?.process?.pid !== input.ownerPid || (!installedBaseline && status.process.buildInfo?.fingerprint !== input.loadedFingerprint) || status.capabilities?.controllerServiceAdoptionVersion !== 1) throw Error('Owner is not eligible for preserving adoption');
    publisherIdentity(status);
    tunnelIdentity(status);
    if (installedBaseline) {
      const admission = artifact.receipt.installedBaseline.admission;
      installedBaseline.assertInstalledRegistration(admission);
      const reported = status.process.buildInfo;
      const originalIdentity = reported?.fingerprint === input.loadedFingerprint && reported.supervisorFingerprint === admission.supervisorFingerprint;
      const adoptedIdentity = reported?.fingerprint === artifact.receipt.fingerprint && reported.supervisorFingerprint === artifact.receipt.supervisorFingerprint;
      // A fresh bundled service module reads the replaced canonical manifest.
      // Original Electron/native custody stays bound to the retained old app.
      if (status.process.appPath !== canonical || (!(installed || input.mode === 'resume') ? !originalIdentity : !originalIdentity && !adoptedIdentity)) throw Error('Original canonical controller owner required');
      const ownerApp = installed || input.mode === 'resume' ? previous : canonical;
      if (!ownerApp || JSON.stringify(installedBaseline.nativeOwner(input.ownerPid,path.join(ownerApp,'Contents/MacOS/Aglit AI'))) !== JSON.stringify(admission.owner)) throw Error('Original installed native occurrence changed');
    } else if (!status.process.appPath?.startsWith('/Applications/.aglit-deploys/controllers/')) throw Error('Immutable controller owner required');
    const loadedApp = installedBaseline && (installed || input.mode === 'resume') ? previous : status.process.appPath;
    const loaded = manifest(loadedApp);
    const retained = loaded.info.files.filter(record=>record.path!==service);
    if (loaded.info.fingerprint !== input.loadedFingerprint || JSON.stringify(retained) !== JSON.stringify(artifact.receipt.retainedArtifacts)) throw Error('Loaded artifacts differ from sealed baseline');
    if (installedBaseline && hash(fs.readFileSync(path.join(loaded.root,'build-info.json'))) !== artifact.receipt.installedBaseline.admission.manifestSha256) throw Error('Original installed manifest changed');
    if (installedBaseline && (installed || input.mode === 'resume')) {
      if (digestPath(loadedApp) !== artifact.receipt.installedBaseline.admission.appDigest) throw Error('Retained original installed bundle changed');
      execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','--test-requirement','=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',loadedApp],{stdio:'pipe',timeout:120000});
      verifyRuntimeArtifacts(loadedApp,loaded.info.files);
    }
    const health = await call('canary/'+encodeURIComponent(input.activeGenerationId)+'/health');
    if (health.success !== true || health.activeGenerationId !== input.activeGenerationId) throw Error('Serving health unavailable');
    return {inventory,status};
  };
  // Resume is bound to its exact retained original operation, never current canonical bytes.
  if (input.mode === 'resume') previous = path.join(maintenanceRoot,input.operationId,'previous.app');
  let before = await check();
  if (input.mode === 'inspect') return {success:true,mode:'inspect',deviceId:input.deviceId,ownerPid:input.ownerPid,activeGenerationId:input.activeGenerationId,controllerRevision:input.controllerRevision,operationState:before.inventory.operationState};
  const deployRoot = path.join(os.homedir(), '.aglit-ai/deploy/aglit-ai');
  const lease = JSON.parse(fs.readFileSync(path.join(deployRoot, '.deploy-locks/build.lease/owner.json')));
  if (lease.pid !== Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID)) throw Error('Canonical heavy deploy lease required');
  process.kill(lease.pid, 0);
  let ancestor = process.pid;
  for (let depth=0; depth<32 && ancestor>1 && ancestor!==lease.pid; depth++) {
    ancestor = Number(execFileSync('/bin/ps',['-o','ppid=','-p',String(ancestor)],{encoding:'utf8',timeout:5000}).trim());
  }
  if (ancestor !== lease.pid) throw Error('Maintenance must run inside its lease owner');
  const id = input.mode === 'resume' ? input.operationId : crypto.randomUUID(), lock = path.join(deployRoot, '.guest-deploy-lock-'+input.vmSlug);
  fs.mkdirSync(lock); // Never reclaim unknown or expired device locks here.
  fs.writeFileSync(path.join(lock,'deploy_id'),id,{flag:'wx'});
  fs.writeFileSync(path.join(lock,'created_at'),String(Math.floor(Date.now()/1000)),{flag:'wx'});
  const operation = path.join(maintenanceRoot, id);
  const staged = path.join(operation,'Aglit AI.app'); previous = path.join(operation,'previous.app');
  try {
    const fresh = await check();
    if (runtimeIdentity(fresh.inventory) !== runtimeIdentity(before.inventory)) throw Error('Runtime changed before installation');
    admitMaintenanceStorage(input.mode, input.operationId);
    if (input.mode === 'resume') {
      const stat = fs.lstatSync(operation);
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o077 || fs.realpathSync(operation) !== operation || fs.existsSync(staged) || fs.existsSync(path.join(operation,'candidate.app')) || fs.existsSync(path.join(operation,'maintenance-receipt.json'))) throw Error('Original uncompleted maintenance custody required');
      const leaves = fs.readdirSync(operation);
      if (!leaves.includes('previous.app') || leaves.some(name=>name!=='previous.app'&&!/^adoption-attempt-[a-f0-9-]{36}\.json$/.test(name))) throw Error('Unknown original maintenance evidence preserved');
      const priorStat = fs.lstatSync(previous);
      if (!priorStat.isDirectory() || priorStat.isSymbolicLink() || priorStat.uid !== process.getuid() || fs.realpathSync(previous) !== previous) throw Error('Original retained bundle custody changed');
      const prior = manifest(previous), loaded = manifest(installedBaseline ? previous : before.status.process.appPath);
      if (prior.info.fingerprint !== input.loadedFingerprint || prior.info.gitCommit !== input.baselineRevision || JSON.stringify(prior.info.files) !== JSON.stringify(loaded.info.files)) throw Error('Retained original baseline differs from loaded owner');
      execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','--test-requirement','=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',previous],{stdio:'pipe',timeout:30000});
      verifyRuntimeArtifacts(previous,prior.info.files);
      if (fs.lstatSync(canonical).isSymbolicLink() || digestPath(canonical) !== artifact.receipt.digest) throw Error('Original installed candidate changed; preserve quarantine');
    } else {
      fs.mkdirSync(maintenanceRoot,{recursive:true,mode:0o700});
      fs.mkdirSync(operation,{mode:0o700});
      if (maintenancePayloads().length !== 0) throw Error('Another original maintenance payload appeared before cloning');
      // Use the same qualified native clone boundary as controller assembly.
      // Darwin CLONE_FORCE cannot silently allocate a full private app copy.
      const cloned = JSON.parse(execFileSync('/usr/bin/python3',[path.join(__dirname,'clone-controller-app.py'),artifact.app,staged],{encoding:'utf8',timeout:150000,maxBuffer:65536}));
      if (cloned.version !== 1 || cloned.method !== 'native-copyfile-clone-force') throw Error('Native maintenance staging clone was not verified');
      if (digestPath(staged) !== artifact.receipt.digest) throw Error('Staged artifact mismatch');
      execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',staged],{stdio:'pipe',timeout:30000});
    }
    const ready = await check();
    if (runtimeIdentity(ready.inventory) !== runtimeIdentity(before.inventory) || ready.status.process.appPath !== before.status.process.appPath ||
      publisherIdentity(ready.status) !== publisherIdentity(before.status) || tunnelIdentity(ready.status) !== tunnelIdentity(before.status) ||
      Object.entries(before.status.sessionPins || {}).some(([key,value])=>JSON.stringify(ready.status.sessionPins?.[key]) !== JSON.stringify(value))) throw Error('Runtime or work pins changed during staging');
    before = ready; // Preserve every current pin, including ones added during staging.
    if (input.mode !== 'resume') {
      if (fs.lstatSync(canonical).isSymbolicLink()) throw Error('Canonical app must not be a symlink');
      fs.renameSync(canonical,previous);
      try {fs.renameSync(staged,canonical);installed=true;} catch(error) {fs.renameSync(previous,canonical);throw error;}
    }
    if (digestPath(canonical) !== artifact.receipt.digest) throw Error('Canonical controller artifact changed');
    const adoptionStartedAt = Date.now();
    attemptFile = path.join(operation,'adoption-attempt-'+crypto.randomUUID()+'.json');
    const attempt = {operationId:id,mode:input.mode,deviceId:input.deviceId,ownerPid:input.ownerPid,activeGenerationId:input.activeGenerationId,receiptSha256:input.receiptSha256,startedAt:adoptionStartedAt,state:'requesting'};
    fs.writeFileSync(attemptFile,JSON.stringify(attempt,null,2),{flag:'wx',mode:0o600});
    adoptionStarted = true;
    const adopted = await call('restart-supervisor',{});
    fs.writeFileSync(attemptFile,JSON.stringify({...attempt,state:'native-returned',success:adopted.success===true,returnedAt:Date.now()},null,2),{mode:0o600});
    if (digestPath(canonical) !== artifact.receipt.digest) throw Error('Adopted controller artifact changed; quarantine preserved');
    const after = await check();
    const pinsPreserved = Object.entries(before.status.sessionPins || {}).every(([key,value])=>JSON.stringify(after.status.sessionPins?.[key]) === JSON.stringify(value));
    const expectedReportedIdentity = installedBaseline ?
      after.status.process.buildInfo.fingerprint === artifact.receipt.fingerprint && after.status.process.buildInfo.supervisorFingerprint === artifact.receipt.supervisorFingerprint :
      after.status.process.buildInfo.supervisorFingerprint === before.status.process.buildInfo.supervisorFingerprint;
    if (adopted.success !== true || !preservedRuntime(before,after,adoptionStartedAt) || after.status.process.appPath !== before.status.process.appPath || !expectedReportedIdentity || !pinsPreserved || publisherIdentity(after.status) !== publisherIdentity(before.status) || tunnelIdentity(after.status) !== tunnelIdentity(before.status)) throw Error('Adoption continuity not verified; quarantine preserved');
    // Retained Electron native custody remains the baseline. The successful
    // handoff reports the separately sealed service manifest for canonical v3 owners.
    const result = {success:true,mode:input.mode,operationId:id,deviceId:input.deviceId,ownerPid:input.ownerPid,activeGenerationId:input.activeGenerationId,controllerRevision:input.controllerRevision,receiptSha256:input.receiptSha256,controllerServiceSha256:artifact.receipt.service.sha256,ownerFingerprint:input.loadedFingerprint,operationState:after.inventory.operationState,runtimeContinuity:true,completedAt:new Date().toISOString()};
    fs.writeFileSync(path.join(operation,'maintenance-receipt.json'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});
    return result;
  } catch(error) {
    if (attemptFile) {
      try { const attempt = JSON.parse(fs.readFileSync(attemptFile)); fs.writeFileSync(attemptFile,JSON.stringify({...attempt,state:'unconfirmed',failedAt:Date.now(),error:String(error.message).slice(0,2000),...(error.native?{native:error.native}:{})},null,2),{mode:0o600}); } catch {}
    }
    // A POST timeout may mean adoption completed. Never overwrite its candidate blindly.
    if (installed && !adoptionStarted) {fs.renameSync(canonical,staged);fs.renameSync(previous,canonical);}
    throw error;
  } finally {
    if (fs.readFileSync(path.join(lock,'deploy_id'),'utf8') === id) fs.rmSync(lock,{recursive:true});
  }
}
module.exports = {maintain, maintenancePayloads, admitMaintenanceStorage};
if (require.main === module) {
  if (process.argv.length !== 3) {console.error('Usage: pipeline-controller-maintenance.cjs input.json');process.exitCode=2;}
  else maintain(JSON.parse(fs.readFileSync(process.argv[2]))).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error.message);process.exitCode=1;});
}
