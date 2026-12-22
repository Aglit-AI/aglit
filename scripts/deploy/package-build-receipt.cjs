'use strict';
// Preserve selector provenance before native allocation. Finished Mac builds
// release superseded Desktop candidates and remove obsolete outputs within the
// same package and environment.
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
// Desktop selectors retain each exact source/environment until its consuming
// publication finishes. A newer source must not overwrite a pending candidate.
function stateFileFor(sourceRoot,packageName,source,environment) {
  need(['desktop-app','host-app'].includes(packageName), 'Exact native package identity required');
  need(environment===undefined || packageName==='desktop-app' && fields(environment,environmentSchema), 'Exact source Desktop environment required');
  need(packageName!=='desktop-app' || typeof source==='string' && /^[a-f0-9]{40}$/.test(source), 'Exact Desktop receipt source required');
  return path.join(sourceRoot,'.deploy-state',packageName+(packageName==='desktop-app'?'-'+source:'')+(environment?'-'+environment.environment:'')+'-package.json');
}
function isStateFile(file,sourceRoot,packageName,source,environment) {
  const current=stateFileFor(sourceRoot,packageName,source,environment);
  // Existing sealed operations keep their original selector; new readers never
  // fall back to it when selecting a new source-keyed Desktop build.
  const legacy=path.join(sourceRoot,'.deploy-state',packageName+(environment?'-'+environment.environment:'')+'-package.json');
  return file===current || file===legacy;
}
function stateFile(sourceRoot,packageName) {
  return stateFileFor(sourceRoot,packageName,packageName==='desktop-app'?sourceHead(sourceRoot,false):undefined,selectedEnvironment(packageName));
}
// The existing native output-slot bound also caps retained pending Desktop
// selectors per source root/environment. Consumed audit tombstones do not count.
function consumingUpload(built,marker,selectedReceiptSha256) {
  const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
  const keys=(v,required,optional=[])=>object(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
  if(!keys(marker,['kind','deletedAt','upload','removed','bytes'],['skipped'])||
    marker.kind!=='aglit-uploaded-artifacts-deleted-v1'||typeof marker.deletedAt!=='string'||marker.deletedAt.length>64||!Number.isFinite(Date.parse(marker.deletedAt))||
    !Number.isSafeInteger(marker.bytes)||marker.bytes<0||!Array.isArray(marker.removed)||marker.removed.length>256||
    !(marker.skipped===undefined||Array.isArray(marker.skipped)&&marker.skipped.length===0)||
    !marker.removed.every(r=>keys(r,['path','bytes'])&&typeof r.path==='string'&&r.path.length>0&&r.path.length<=4096&&
      !/[\x00-\x1f\x7f]/.test(r.path)&&path.basename(r.path)===r.path&&!['.','..'].includes(r.path)&&Number.isSafeInteger(r.bytes)&&r.bytes>=0))return false;
  const total=marker.removed.reduce((sum,r)=>sum+r.bytes,0);
  if(!Number.isSafeInteger(total)||total!==marker.bytes)return false;
  const u=marker.upload,archive=built.assets.find(a=>a.name.endsWith('.zip'));
  // Stable is the last consumer for every identity. Only the staging identity
  // additionally has runStaging()'s explicit staging-only payload deletion.
  const channels=built.aglitDesktopEnvironment?.environment==='staging'?['staging','stable']:['stable'];
  return keys(u,['registry','package','platform','version','sourceCommit','archiveSha256','channel','buildReceiptSha256','assets'],['aglitDesktopEnvironment','runtimeVersion'])&&
    u.registry==='npm'&&u.package==='desktop-app'&&u.platform===built.platform&&u.version===built.version&&u.sourceCommit===built.source&&channels.includes(u.channel)&&
    typeof selectedReceiptSha256==='string'&&/^[a-f0-9]{64}$/.test(selectedReceiptSha256)&&u.buildReceiptSha256===selectedReceiptSha256&&
    JSON.stringify(u.assets)===JSON.stringify(built.assets)&&JSON.stringify(u.aglitDesktopEnvironment)===JSON.stringify(built.aglitDesktopEnvironment)&&
    (u.runtimeVersion===undefined||typeof u.runtimeVersion==='string'&&u.runtimeVersion.length<=256&&!/[\x00-\x1f\x7f]/.test(u.runtimeVersion))&&
    archive&&u.archiveSha256===archive.sha256&&built.assets.every(a=>marker.removed.some(r=>r.path===a.name));
}
// A candidate whose publication never happened (a failed, cancelled or superseded
// run, or a stage nobody promoted) used to hold its output selection for ever, so
// four of them stopped every later build. When all selections are taken, the
// oldest candidates that are not this build's own source and have been untouched
// for SUPERSEDED_MS give theirs up: the payload goes, receipts and logs stay beside
// payload-retired.json, and the selector moves to .deploy-state/retired-selectors.
// Promoting such a candidate later needs a rebuild of that commit.
const SUPERSEDED_MS=90*60_000;
function retireSupersededCandidate(directory,candidate,reason){
  const {file,held,built}=candidate;
  need(/[\\/](?:github-build-|customer-)[^\\/]+(?:[\\/]artifacts)?$/.test(built.directory),'Reserved package output directory required');
  files.unchanged(file,held);
  const retiredAt=new Date().toISOString(),note={kind:'aglit-superseded-candidate-retired-v1',retiredAt,sourceCommit:built.source,version:built.version,
    selector:path.basename(file),buildReceiptSha256:held.sha256,reason:reason||'All Desktop output selections were pending; this superseded candidate released its selection. Rebuild this commit before promoting it.'};
  if(fs.existsSync(built.directory)){
    for(const name of fs.readdirSync(built.directory))if(!/\.(?:json|ya?ml|log|blockmap)$/.test(name))fs.rmSync(path.join(built.directory,name),{recursive:true,force:true});
    fs.writeFileSync(path.join(built.directory,'payload-retired.json'),JSON.stringify(note)+'\n',{mode:0o600});
  }
  const retired=path.join(directory,'retired-selectors');fs.mkdirSync(retired,{recursive:true,mode:0o700});
  const stamp=retiredAt.replace(/[^0-9]/g,'').slice(0,14);
  fs.writeFileSync(path.join(retired,path.basename(file)+'.'+stamp+'.note.json'),JSON.stringify(note)+'\n',{mode:0o600});
  fs.renameSync(file,path.join(retired,path.basename(file)+'.'+stamp));
  console.warn('Released the output selection of superseded Desktop candidate '+built.source.slice(0,10)+' ('+built.version+'); rebuild it before promoting.');
}
// Candidates that can never be published release their selection at once instead
// of waiting for every slot to fill and for SUPERSEDED_MS:
// - a selector whose package directory is already gone (nothing to delete; only
//   the selector moves to retired-selectors);
// - a Staging candidate older than a Staging package already published from this
//   computer. Production candidates keep the slot rule (two newest plus the
//   highest version awaiting promotion). This build's own source is never retired.
function unpublishableCandidates(candidates,environment,newestPublished,current){
  if(!current)return [];
  return candidates.filter(c=>c.built.source!==current&&(c.orphaned||environment?.environment==='staging'&&
    typeof newestPublished==='string'&&c.built.version.localeCompare(newestPublished,'en',{numeric:true})<0));
}
// Each Desktop run leaves a Staging and a Production candidate of about 2.6 GB.
// The controller skips an older run's Staging verification once a newer build
// succeeds, and an older run's Production promotion once a newer candidate
// reaches it. Waiting for four pending candidates per environment and a
// 90-minute quiet window kept up to ten outputs on Brian (2026-12-21) and
// stopped Mac builds at the 10 GB disk reserve. Mac candidates superseded by a
// newer one go as soon as nothing has them open:
// - Staging keeps its newest version.
// - Production keeps its newest version and its two most recently built
//   candidates (a newer build whose Staging check fails, or a backfill), but
//   none older than a Production release already published from this computer.
// This build's own source is never retired.
const byVersion=(a,b)=>a.built.version.localeCompare(b.built.version,'en',{numeric:true});
function supersededCandidates(candidates,environment,current,newestPublished){
  if(!current)return [];
  const live=candidates.filter(c=>!c.orphaned),keep=new Set();
  const released=c=>typeof newestPublished==='string'&&c.built.version.localeCompare(newestPublished,'en',{numeric:true})<0;
  const newest=live.slice().sort((a,b)=>byVersion(b,a)||b.modified-a.modified);
  if(newest.length)keep.add(newest[0]);
  if(environment?.environment!=='staging')for(const c of live.slice().sort((a,b)=>b.modified-a.modified).slice(0,2))keep.add(c);
  return live.filter(c=>(!keep.has(c)||released(c))&&c.built.source!==current);
}
function pendingSelectorBudget(sourceRoot,platform,environment,options={}) {
  const directory=path.join(sourceRoot,'.deploy-state'),suffix=(environment?'-'+environment.environment:'')+'-package.json';
  const maximum=require('./package-output-slots.cjs').MAX,deadline=Date.now()+30000;
  need(Number.isInteger(maximum)&&maximum>0&&maximum<=32,'Closed native package output bound required');
  const entries=[],inventory=fs.opendirSync(directory);let observed=0;
  try{for(let entry;(entry=inventory.readSync())!==null;){need(++observed<=65536&&Date.now()<deadline,'Bounded Desktop selector inventory required');entries.push(entry.name);}}
  finally{inventory.closeSync();}
  entries.sort();let pending=0;const candidates=[];let newestPublished;
  // Windows verifies private-file ACLs in a native helper. Recheck the original
  // reads together so launching that helper per receipt cannot exhaust the lock budget.
  const assertions = new Map();
  const verifyAssertions = () => {
    if (!assertions.size) return;
    files.withPrivateAssertionBatch(
      token => { for (const [file, held] of assertions) files.collectPrivateAssertion(token, file, held); },
      token => { for (const [file, held] of assertions) files.unchanged(file, held, token); }
    );
    need(Date.now() < deadline, 'Desktop selector inventory deadline reached; preserve pending candidates');
    assertions.clear();
  };
  const verifyOriginal = (file, held) => {
    if (process.platform !== 'win32') return files.unchanged(file, held);
    if (assertions.has(file)) verifyAssertions();
    assertions.set(file, held);
    // Each batch starts PowerShell and compiles the ACL helper. Keep 128
    // receipts and markers per pass, half the native limit of 256 held files.
    if (assertions.size >= 128) verifyAssertions();
  };
  for(const name of entries){
    need(Date.now()<deadline,'Desktop selector inventory deadline reached; preserve pending candidates');
    if(!new RegExp('^desktop-app-[a-f0-9]{40}'+suffix.replaceAll('.','\\.')+'$').test(name))continue;
    const file=path.join(directory,name),held=files.readForPrivateAssertion(file);need(held,'Original pending Desktop selector required');
    const built=JSON.parse(held.bytes);validateBuild(built,'desktop-app',platform);
    need(file===stateFileFor(sourceRoot,'desktop-app',built.source,built.aglitDesktopEnvironment) &&
      JSON.stringify(built.aglitDesktopEnvironment)===JSON.stringify(environment),'Pending Desktop selector identity changed');
    // Both reads are re-admitted by verifyOriginal (one native batch on Windows) before use.
    const marker=files.readForPrivateAssertion(path.join(built.directory,'uploaded-artifacts-deleted.json'));
    const consumed=marker && consumingUpload(built,JSON.parse(marker.bytes),held.sha256) && built.assets.every(a=>{
      const asset=path.join(built.directory,a.name);files.canonical(asset);
      try{fs.lstatSync(asset);return false;}catch(error){if(error.code!=='ENOENT')throw error;return true;}
    });
    verifyOriginal(file,held);if(marker)verifyOriginal(path.join(built.directory,'uploaded-artifacts-deleted.json'),marker);
    if(!consumed){pending++;candidates.push({file,held,built,modified:fs.statSync(file).mtimeMs,orphaned:!fs.existsSync(built.directory)});}
    else if(!newestPublished||built.version.localeCompare(newestPublished,'en',{numeric:true})>0)newestPublished=built.version;
  }
  verifyAssertions();
  if(options.retireSuperseded){
    let current;try{current=sourceHead(sourceRoot,false);}catch{}
    for(const candidate of unpublishableCandidates(candidates,environment,newestPublished,current)){
      retireSupersededCandidate(directory,candidate,candidate.orphaned
        ?'The package directory of this candidate no longer exists, so it can no longer be published. Rebuild this commit before promoting it.'
        :'A newer Staging package ('+newestPublished+') was already published, so this Staging candidate can no longer be published. Rebuild this commit before promoting it.');
      candidates.splice(candidates.indexOf(candidate),1);pending--;
    }
    if(platform==='mac'&&process.platform==='darwin'){
      const allocation=require('./package-output-allocation.cjs');
      for(const candidate of supersededCandidates(candidates,environment,current,newestPublished)){
        try{
          if(fs.existsSync(candidate.built.directory))allocation.assertOutputsIdle([path.dirname(candidate.built.directory)]);
          retireSupersededCandidate(directory,candidate,'A newer '+(environment?.environment||'production')+' Desktop candidate superseded this one, so its run no longer needs the payload. Rebuild this commit before promoting it.');
          candidates.splice(candidates.indexOf(candidate),1);pending--;
        }catch(error){
          console.warn('[PackageOutput] Kept superseded Desktop candidate '+candidate.built.source.slice(0,10)+' ('+candidate.built.version+', '+(environment?.environment||'production')+'): '+String(error.message).slice(0,200));
        }
      }
    }
  }
  if(pending>=maximum&&options.retireSuperseded){
    let current;try{current=sourceHead(sourceRoot,false);}catch{}
    // Backfills can finish after a newer release. Keep the two most recent
    // receipts and also protect the highest Production version awaiting promotion.
    // If none can be retired safely, leave the existing capacity refusal in place.
    candidates.sort((a,b)=>a.modified-b.modified);
    const kept=new Set(environment?[]:candidates.slice(-2));
    if (!environment && candidates.length) {
      const latest = candidates.reduce((best, candidate) =>
        candidate.built.version.localeCompare(best.built.version, 'en', { numeric: true }) > 0
          ? candidate : best);
      for (const candidate of candidates) {
        if (candidate.built.version === latest.built.version) kept.add(candidate);
      }
    }
    for(const candidate of candidates){
      if(pending<maximum)break;
      if(!current||kept.has(candidate)||candidate.built.source===current||Date.now()-candidate.modified<SUPERSEDED_MS)continue;
      retireSupersededCandidate(directory,candidate);pending--;
    }
  }
  {
    if(pending>=maximum)throw Object.assign(Error('Pending Desktop source candidates occupy all '+maximum+' output selections; preserve their bytes until consuming publication or legitimate owner resolution'),{code:'DESKTOP_PENDING_SELECTOR_CAPACITY',capacityReason:'pending-selectors',pending,maximum});
  }
  return {pending,maximum};
}
function createSelectorDatabase(directory,file,DatabaseSync){
  if(fs.existsSync(file))return;
  const temporary=path.join(directory,'.desktop-receipt-lock-'+crypto.randomUUID());files.exclusiveDirectory(temporary);
  const generated=path.join(temporary,'empty.sqlite'),memory=new DatabaseSync(':memory:');let held,failure;
  try{
    // Generate a public, empty 4 KiB SQLite page using this pinned interpreter.
    // A valid initialized page avoids SQLite creating a rollback sidecar merely
    // to initialize a zero-byte file when taking its first write reservation.
    memory.exec('PRAGMA page_size=4096');memory.prepare('VACUUM INTO ?').run(generated);memory.close();
    files.canonical(generated);const fd=fs.openSync(generated,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let bytes;
    try{held=fs.fstatSync(fd,{bigint:true});need(held.isFile()&&held.nlink===1n&&held.size===4096n&&
      (typeof process.getuid!=='function'||held.uid===BigInt(process.getuid())),'Original empty SQLite template required');
      bytes=fs.readFileSync(fd);need(bytes.subarray(0,16).equals(Buffer.from('SQLite format 3\0'))&&
        held.dev===fs.lstatSync(generated,{bigint:true}).dev&&held.ino===fs.lstatSync(generated,{bigint:true}).ino,'Empty SQLite template changed');
    }finally{fs.closeSync(fd);}
    try{files.exclusive(file,bytes);}catch(error){if(!fs.existsSync(file))throw error;}
  }catch(error){failure=error;throw error;}finally{
    try{
    try{memory.close();}catch{}
    files.directory(temporary,true);need(fs.readdirSync(temporary).every(name=>name==='empty.sqlite'),'Private SQLite bootstrap changed');
    if(held){const current=fs.lstatSync(generated,{bigint:true});need(current.dev===held.dev&&current.ino===held.ino&&current.nlink===1n,'Empty SQLite template changed');fs.unlinkSync(generated);}
    if(held||!fs.existsSync(generated))fs.rmdirSync(temporary);
    }catch(error){if(!failure)throw error;}
  }
}
async function reserveSelectorBudget(sourceRoot,packageName,platform,environment,selectReceipt,additionalEnvironments=[]){
  if(packageName!=='desktop-app'||!selectReceipt)return null;
  identity(packageName,platform);need(environment===undefined||fields(environment,environmentSchema),'Exact Desktop selector scope required');
  need(Array.isArray(additionalEnvironments)&&additionalEnvironments.length<=2&&additionalEnvironments.every(v=>v===undefined||fields(v,environmentSchema)),'Bounded Desktop selector scopes required');
  const directory=path.join(sourceRoot,'.deploy-state');await files.privateDirectory(directory);
  const file=path.join(directory,'desktop-receipt-selection.sqlite');files.canonical(file);
  // Only this private initialized lock page is opened; no application data,
  // SQL data writes, WAL, SHM or journal sidecars belong to this contract.
  const {DatabaseSync}=require('node:sqlite');createSelectorDatabase(directory,file,DatabaseSync);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let db,closed=false,locked=false,original,nativeIdentity;
  const fileIdentity=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs'].map(k=>String(s[k])).join(':');
  const check=()=>{
    files.directory(directory,true);files.canonical(file);
    const held=fs.fstatSync(fd,{bigint:true}),named=fs.lstatSync(file,{bigint:true});
    need(held.isFile()&&!named.isSymbolicLink()&&held.nlink===1n&&held.size===4096n&&
      (typeof process.getuid!=='function'||held.uid===BigInt(process.getuid()))&&
      (process.platform==='win32'||!(held.mode&0o077n))&&fileIdentity(held)===fileIdentity(named)&&
      (original===undefined||fileIdentity(held)===original),'Original private Desktop selection lock changed');
    for(const suffix of ['-journal','-wal','-shm']){const side=file+suffix;files.canonical(side);try{fs.lstatSync(side);throw Error('Unexpected Desktop selection SQLite sidecar; preserve it');}catch(error){if(error.code!=='ENOENT')throw error;}}
    if(process.platform==='win32'){
      const proof=require('./customer-controller-windows-custody.cjs').admitWindowsReceiptSelectionFile(file),current=proof.sid+':'+proof.identity;
      need(nativeIdentity===undefined||current===nativeIdentity,'Native Desktop selection lock identity changed');nativeIdentity=current;
    }
    return fileIdentity(held);
  };
  const close=()=>{if(closed)return;closed=true;let failure;try{check();}catch(error){failure=error;}try{if(locked)db.exec('ROLLBACK');}catch(error){failure||=error;}finally{try{db?.close();}finally{fs.closeSync(fd);}}if(failure)throw failure;};
  try{
    original=check();db=new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE');locked=true;check();
    need(db.prepare('SELECT name FROM sqlite_schema LIMIT 1').get()===undefined,'Desktop selection lock must contain no application schema');
    const budget=pendingSelectorBudget(sourceRoot,platform,environment,{retireSuperseded:true});
    for(const scope of additionalEnvironments)pendingSelectorBudget(sourceRoot,platform,scope,{retireSuperseded:true});
    check();
    return {close,check,budget};
  }catch(error){try{close();}catch{}throw error;}
}
function sourceHead(root,requireClean=true) {
  need(typeof requireClean==='boolean','Explicit package source inspection required');files.canonical(root);
  const env={...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'};
  for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE'])delete env[key];
  const probe = args => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'diff.autoRefreshIndex=false', '-c', 'credential.interactive=false', ...args], { cwd: root, encoding: 'utf8', timeout: 10000, maxBuffer: 1048576, env }).trim();
  const head = probe(['rev-parse', 'HEAD']);
  need(/^[a-f0-9]{40}$/.test(head),'Exact package Git source root required');
  const gitRoot=fs.realpathSync(probe(['rev-parse','--show-toplevel'])),expectedRoot=fs.realpathSync(root);
  let sameRoot=gitRoot===expectedRoot;
  if(!sameRoot&&process.platform==='win32'&&gitRoot.toLowerCase()===expectedRoot.toLowerCase()){
    const actual=fs.statSync(gitRoot,{bigint:true}),expected=fs.statSync(expectedRoot,{bigint:true});
    sameRoot=actual.isDirectory()&&expected.isDirectory()&&actual.ino!==0n&&actual.dev===expected.dev&&actual.ino===expected.ino;
  }
  need(sameRoot,'Exact package Git source root required');
  if(requireClean)need(probe(['status', '--porcelain=v1', '--untracked-files=no']) === '', 'Package source changed; tracked files must remain clean');
  need(probe(['rev-parse', 'HEAD']) === head, 'Package source changed during inspection');
  return head;
}
function plannedOutputs(root, packageName, platform, suffix, allocation, source) {
  if (allocation) { need(allocation.sourceRoot === root && allocation.packageName === packageName && allocation.platform === platform && allocation.outputSuffix === suffix, 'Original package allocation differs'); return allocation.outputs; }
  identity(packageName, platform); files.canonical(root); need(UUID.test(suffix), 'Reserved native package output identity required');
  const workspace = path.join(root, 'release', 'github-build-' + suffix);
  const customerOutput = packageName === 'host-app' ? path.join(root, 'release', 'customer-' + suffix) : null;
  return { workspace, outputDirectory: packageName === 'host-app' && platform === 'win' ? customerOutput : path.join(workspace, 'artifacts'), customerOutput, controllerOutput: packageName === 'host-app' ? require('./controller-output-layout.cjs').controllerOutput(root,source,suffix) : null };
}
function validateBuild(built, packageName, platform) {
  identity(packageName, platform);
  need(built && typeof built === 'object' && !Array.isArray(built) && Object.keys(built).filter(key=>key!=='aglitDesktopEnvironment').sort().join(',') === 'assets,continuous,directory,platform,source,version,windowsSigningPolicy' && (built.aglitDesktopEnvironment===undefined||packageName==='desktop-app'&&fields(built.aglitDesktopEnvironment,environmentSchema)) && built.platform === platform && /^[a-f0-9]{40}$/.test(built.source) && /^\d+\.\d+\.\d+$/.test(built.version) && typeof built.continuous === 'boolean' && buildSchema.properties.windowsSigningPolicy.enum.includes(built.windowsSigningPolicy) && (platform === 'win' || built.windowsSigningPolicy === 'signed') && typeof built.directory === 'string' && path.isAbsolute(built.directory) && path.normalize(built.directory) === built.directory && Array.isArray(built.assets), 'Exact native package build receipt required');
  const names = assetNames(built.version, platform, packageName, built.aglitDesktopEnvironment);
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
  const held = await files.holdAssets(directory, assetNames(version, platform, packageName, environment), (packageName === 'host-app' ? 32 : 8) * 1024 ** 3);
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
  const outputs = plannedOutputs(sourceRoot, packageName, platform, record.outputSuffix, allocation, source);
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
  need(packageName!=='desktop-app' || !selectReceipt || !previous, 'Original Desktop source candidate already selected; preserve its accepted bytes');
  const selectorLock=await reserveSelectorBudget(sourceRoot,packageName,platform,environment,selectReceipt);
  try {
  // The original pre-lock read is not an allocation claim: a competing same-
  // source producer may have selected its immutable receipt while we waited.
  files.unchanged(stateFile,previous);
  need(sourceHead(sourceRoot)===source&&JSON.stringify(selectedEnvironment(packageName))===JSON.stringify(environment),'Package source/environment changed before allocation');
  const resourceJobId = process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID;
  need(resourceJobId === undefined || UUID.test(resourceJobId), 'Original Pipeline resource job identity required');
  const sourceAdmission = sourcePolicy?.buildAdmission(sourceRoot, packageName, platform) ?? null;
  if(options.beforeAllocate!==undefined){
    need(typeof options.beforeAllocate==='function','Internal native dependency callback required');
    await options.beforeAllocate();selectorLock?.check();
    need(sourceHead(sourceRoot)===source&&JSON.stringify(selectedEnvironment(packageName))===JSON.stringify(environment),'Package source/environment changed during dependency preparation');
  }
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
  const outputs = plannedOutputs(sourceRoot,packageName,platform,outputSuffix,allocation,source);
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
      const names = assetNames(version, platform, packageName, environment);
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
        files.replace(stateFile, bytes, previous, () => { selectorLock?.check(); need(sourceHead(sourceRoot) === source, 'Package source changed; preserve prior selected build'); held.assertUnchanged(); }, () => { published = true; });
        update({ selectedReceiptSha256: hash(bytes), selectedReceiptPublished: true, state: 'built' });
      } finally { held.close(); }
    },
    async finish(success) {
      try {
      need(!closed && typeof success === 'boolean' && (!success || published || !selectReceipt && archived), 'Original unfinished package build required');
      update({ state: success ? 'built' : 'build-attention', selectedReceiptPublished: published, finishedAt: new Date().toISOString(), nativeDescendantClosureVerified: false }); closed = true;
      try {
      if (success && published && sourceAdmission) sourcePolicy.selectBuild({sourceRoot, packageName, capsule, record, builtBytes:completedBytes});
      // Release candidates this build superseded in both Desktop environments
      // while the selection lock is still held, then remove their outputs. A
      // failed build sweeps too: failures under disk pressure must not let
      // older outputs pile up until the reserve stops every later build.
      if (selectorLock && packageName === 'desktop-app' && platform === 'mac') {
        try {
          selectorLock.check();
          for (const scope of [undefined, require('../../packages/desktop-app/shared/desktop-environment.cjs').descriptor('staging')]) {
            try { pendingSelectorBudget(sourceRoot, platform, scope, { retireSuperseded: true }); }
            catch (error) { if (error.code !== 'DESKTOP_PENDING_SELECTOR_CAPACITY') throw error; }
          }
          selectorLock.check();
        } catch (error) {
          console.warn('[PackageOutput] Superseded Desktop candidate cleanup deferred: '+String(error.message).slice(0,200));
        }
      }
      if (allocation) {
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
      } finally { selectorLock?.close(); }

    },
  };
  } catch(error) {
    if(allocation?.slot)try{require('./package-output-slots.cjs').release(allocation);}catch{/* Preserve only an unknown changed claim. */}
    throw error;
  }
  } catch(error) { try{selectorLock?.close();}catch{/* Preserve the original failure; never infer native custody from cleanup. */}throw error; }
}
module.exports = { selectedEnvironment, stateFileFor, isStateFile, stateFile, consumingUpload, pendingSelectorBudget, unpublishableCandidates, reserveSelectorBudget, begin, assets, validateBuild, plannedOutputs, assertBuildReservation, sourceHead };
