'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const { DatabaseSync } = require('node:sqlite');
const { parsePackageCdBuildRequest, parsePackageCdBuildStatus, parseRetainedFailure, parsePackageCdRecoveryStatus, parsePackageCdRecoveryRequest } = require('../src/package-cd-report.cjs');
const storage = require('./package-cd-storage.cjs');
const sourceLayout = require('./package-cd-build-source.cjs');
const {preserveClosedCommandFailure,targetForSignature}=require('./package-cd-failed-build.cjs');
const git = (directory, args) => execFileSync('git', args, {cwd:directory,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_TERMINAL_PROMPT:'0'}}).trim();
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const originalFile = (config, target) => path.join(config.stateDirectory, target.id + '.json');
const productionPlan = stages => JSON.stringify(stages) === JSON.stringify(['default']) || JSON.stringify(stages) === JSON.stringify(['default','verify-production']);
function supported(config, target) {
  return process.platform === 'darwin' && config.branch === 'master' && config.report?.key === 'package-cd:agle' &&
    (!target.platform || target.platform === 'darwin') &&
    (target.package === 'packages/desktop-app' && (target.buildScript ?? 'build') === 'build' && JSON.stringify(target.stages) === JSON.stringify(['canary','verify-canary','default','verify-production']) ||
      target.package === 'packages/public-api' && ['build','build:raw'].includes(target.buildScript ?? 'build') && productionPlan(target.stages) ||
      target.id === 'web-app' && target.package === 'packages/web-app' && (target.buildScript ?? 'build') === 'build' && productionPlan(target.stages));
}
function privateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== path.resolve(directory) || stat.uid !== process.getuid() || stat.mode & 0o077) throw Error('Private build intent state required');
}
function ownedRepository(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== path.resolve(directory)) throw Error('Original source repository custody unavailable');
  if (process.platform === 'win32') require('../../../scripts/deploy/customer-controller-windows-custody.cjs').admitWindowsDirectory(directory, false);
  else if (stat.uid !== process.getuid() || stat.mode & 0o022) throw Error('Original source repository custody unavailable');
}
function durableRepository(target) {
  const common = path.resolve(git(target.directory, ['rev-parse','--path-format=absolute','--git-common-dir']));
  if (path.basename(common) !== '.git' || /\/release-tooling\/runner-[a-f0-9]{40}\/source\/\.git$/.test(common)) throw Error('Durable original source repository required');
  const directory = path.dirname(common);
  if (process.platform === 'win32') require('../../../scripts/deploy/customer-controller-windows-custody.cjs').admitPublicWindowsGitDirectories(directory,common);
  else { ownedRepository(directory); ownedRepository(common); }
  if (path.resolve(git(directory, ['rev-parse','--show-toplevel'])) !== directory || path.resolve(git(directory, ['rev-parse','--path-format=absolute','--git-common-dir'])) !== common) throw Error('Original repository binding changed');
  const origin = git(directory, ['remote','get-url','origin']);
  if (!['https://github.com/Aglit-AI/monorepo.git','git@github.com:Aglit-AI/monorepo.git','ssh://git@github.com/Aglit-AI/monorepo.git'].includes(origin)) throw Error('Original repository origin unavailable');
  return {directory, origin};
}
async function observeMaster(config, target) {
  if (!supported(config, target)) return undefined;
  try {
    if (target.package === 'packages/web-app') {
      const state = JSON.parse(originalBytes(config,target));
      if (!['attention','build-failed'].includes(state.phase) || !['build','default'].includes(state.stage) || state.failureCommandClosed !== true) return undefined;
    }
    const {directory} = durableRepository(target);
    if(config.sourceReadTransport!==undefined)return {sourceCommit:require('../../../scripts/deploy/package-source-read-transport.cjs').observe(directory,'master',config.sourceReadTransport),checkedAt:new Date().toISOString()};
    const {stdout} = await exec('git', ['ls-remote','--exit-code','origin','refs/heads/master'], {cwd:directory,encoding:'utf8',timeout:15000,maxBuffer:1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});
    const output = stdout.trim();
    const match = /^([a-f0-9]{40})\trefs\/heads\/master$/.exec(output);
    return match ? {sourceCommit:match[1],checkedAt:new Date().toISOString()} : undefined;
  } catch { return undefined; }
}
function paths(config, target, request) {
  const root = sourceLayout.attemptRoot(config.stateDirectory,target.id,request.requestId);
  const layout=sourceLayout.readSourceLayout(config.stateDirectory,target.id,request.requestId);
  return {root, directory:layout?.directory??path.join(root,'source'), stateFile:path.join(root,'state.json'), layout};
}
// A superseded intent is terminal; only the separate automatic queue continues
// in its owned build workspace, with the retained failure still untouched.
const continuesQueue = record => Boolean(record && ['active','completed','superseded'].includes(record.status));
function status(record) {
  const request = parsePackageCdBuildRequest(record.request_bytes);
  if(record.status === 'superseded' && record.reason !== 'source-changed')throw Error('Invalid superseded build outcome');
  return parsePackageCdBuildStatus({requestId:request.requestId,status:record.status === 'superseded' ? 'blocked' : record.status,sourceCommit:request.buildSourceCommit,requestedAt:request.requestedAt,...(record.reason ? {reason:record.reason} : {})});
}

function privateStateBytes(file) {
  const before=fs.lstatSync(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||before.mode&0o077||before.size>1048576||fs.realpathSync(file)!==file)throw Error('Retained state custody unavailable');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {
    const held=fs.fstatSync(fd),bytes=Buffer.alloc(before.size+1),length=fs.readSync(fd,bytes,0,bytes.length,0),after=fs.lstatSync(file),last=fs.fstatSync(fd);
    if(['dev','ino','size','mode','uid','nlink','mtimeMs','ctimeMs'].some(key=>before[key]!==held[key]||held[key]!==after[key]||held[key]!==last[key])||length!==before.size)throw Error('Retained state changed');
    return bytes.subarray(0,length);
  } finally {fs.closeSync(fd);}
}
const originalBytes = (config,target) => privateStateBytes(originalFile(config,target));
const retainedVolumes=new Map();
function retainedVolume(file,device){
  if(retainedVolumes.has(device))return retainedVolumes.get(device);
  const value=JSON.parse(execFileSync('/usr/bin/python3',['-I','-B',path.resolve(__dirname,'../../../scripts/deploy/pipeline-output-volume.py'),file],{
    encoding:'utf8',timeout:10000,maxBuffer:4096,stdio:['ignore','pipe','pipe'],
  }));
  if(value.version!==1||typeof value.volumeUuid!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.volumeUuid))throw Error('Stable retained input volume required');
  retainedVolumes.set(device,value.volumeUuid);return value.volumeUuid;
}

// A warm capture may advance after its first execution. Only the original
// closed-command archive can bind that later HEAD as the previous donor.
// This admits read-only sharing of fixed committed inputs, not source disposal.
function closedGeneratedInputSource(stateDirectory,targetId,request,event,nextSource) {
  const f=event.failedOccurrence,sha=value=>/^[a-f0-9]{64}$/.test(value||''),commit=value=>/^[a-f0-9]{40}$/.test(value||'');
  const requireBound=(value)=>{if(!value)throw Error('Original closed generated-input source unavailable');};
  const control=file=>{
    const before=fs.lstatSync(file,{bigint:true}),bytes=privateStateBytes(file),after=fs.lstatSync(file,{bigint:true});
    const identity=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k]));
    requireBound(JSON.stringify(identity(before))===JSON.stringify(identity(after)));
    return {bytes,sha256:digest(bytes),identity:identity(before)};
  };
  requireBound(f&&commit(f.sourceCommit)&&commit(f.nextSource)&&f.nextSource===nextSource&&sha(f.stateSha256)&&f.archiveSha256===f.stateSha256&&sha(f.admissionSha256));
  requireBound(f.stateFile===path.join(sourceLayout.attemptRoot(stateDirectory,targetId,request.requestId),'state.json'));
  const fingerprint=digest(Buffer.from(JSON.stringify([targetId,f.sourceCommit,f.stage,f.failedAt,f.stateSha256,f.signature]))),root=path.join(stateDirectory,'recovery','closed-commands',targetId,fingerprint);
  requireBound(f.archiveFile===path.join(root,'failed-state.json')&&f.admissionFile===path.join(root,f.nextSource+'.'+f.admissionSha256+'.json'));
  const stateControl=control(f.archiveFile),admissionControl=control(f.admissionFile),state=JSON.parse(stateControl.bytes),native=f.nativeClosure;
  requireBound(stateControl.sha256===f.archiveSha256&&admissionControl.sha256===f.admissionSha256&&state.id===targetId&&state.sha===f.sourceCommit&&state.signature===f.previousSignature&&state.stage===f.stage&&state.failedAt===f.failedAt&&['attention','build-failed','waiting'].includes(state.phase));
  requireBound(native?.kind==='package-dispatch-closed-v1'&&native.targetId===targetId&&native.sourceCommit===f.sourceCommit&&native.owner===path.posix.basename(state.package||'')&&Number.isSafeInteger(native.worker?.pid)&&native.worker.pid>1&&typeof native.worker.birth==='string'&&native.worker.birth.length>0&&Number.isFinite(Date.parse(native.createdAt))&&Date.parse(native.createdAt)<=Date.parse(f.failedAt)&&Date.parse(f.failedAt)<=Date.parse(native.finishedAt)&&Number.isSafeInteger(native.closedPredecessors?.count)&&native.closedPredecessors.count>=0&&sha(native.closedPredecessors.sha256));
  const expected={kind:'aglit-closed-command-successor-v1',targetId,package:state.package,sourceCommit:f.sourceCommit,stage:f.stage,failedAt:f.failedAt,previousSignature:f.previousSignature,signature:f.signature,stateFile:f.stateFile,stateSha256:f.stateSha256,nextSource:f.nextSource,integration:'requires-normal-exact-fetch-and-fast-forward',predecessor:native};
  requireBound(admissionControl.bytes.equals(Buffer.from(JSON.stringify(expected)+'\n')));
  let reconciledProof;
  if(state.failureCommandClosed!==true){
    // The original successor producer supports positively reconciled failures
    // without rewriting their immutable archived failureCommandClosed flag.
    requireBound(state.failureCommandClosed===false&&state.nativeClosureUnconfirmed!==true&&targetId==='desktop-mac'&&state.package==='packages/desktop-app');
    const target={id:targetId,package:state.package,directory:path.join(path.dirname(f.stateFile),'source')};
    const dispatchRoot=path.join(stateDirectory,'package-dispatch'),journalFile=path.join(dispatchRoot,'journal.sqlite');
    privateDirectory(dispatchRoot);
    const journalStat=fs.lstatSync(journalFile);
    requireBound(journalStat.isFile()&&!journalStat.isSymbolicLink()&&journalStat.nlink===1&&journalStat.uid===process.getuid()&&!(journalStat.mode&0o077)&&fs.realpathSync(journalFile)===journalFile);
    const journal=new DatabaseSync(journalFile,{readOnly:true});
    try{
      journal.exec('PRAGMA busy_timeout=3000');
      const previous=journal.prepare('SELECT * FROM attempts WHERE id=?').get(native.id);
      const events=journal.prepare("SELECT kind,source_commit,at FROM events WHERE attempt_id=? AND owner=? AND kind LIKE 'worker-native-reconciled:%' LIMIT 2").all(native.id,native.owner);
      requireBound(previous&&previous.status==='closed'&&previous.owner===native.owner&&previous.source_commit===native.packageSourceCommit&&previous.created_at===native.createdAt&&previous.finished_at===native.finishedAt&&previous.worker_pid===native.worker.pid&&previous.worker_birth===native.worker.birth&&previous.exit_code===native.worker.exitCode&&previous.exit_signal===null&&events.length===1&&/^worker-native-reconciled:[a-f0-9]{64}$/.test(events[0].kind)&&events[0].source_commit===f.sourceCommit&&Date.parse(events[0].at)>=Date.parse(previous.finished_at)&&Date.parse(events[0].at)<=Date.now());
      const originalConfig=path.join(dispatchRoot,'reconciliations',native.id+'-inspected-v1','original-config.json');
      const config=fs.existsSync(originalConfig)?JSON.parse(privateStateBytes(originalConfig)):{stateDirectory,branch:'master',targets:[target]};
      requireBound(config.stateDirectory===stateDirectory&&config.branch==='master');
      const verify=require('./package-cd-native-command-closure.cjs').readNativeCommandClosure(config,target,state,{bytes:stateControl.bytes,sha256:stateControl.sha256});
      requireBound(typeof verify==='function');
      reconciledProof=events[0].kind.slice('worker-native-reconciled:'.length);
      verify({...previous,successor_source:f.nextSource,native_command_closure_sha256:reconciledProof});
    }finally{journal.close();}
  }
  return {sourceCommit:f.sourceCommit,sourceProofSha256:digest(Buffer.from(JSON.stringify([stateControl.sha256,stateControl.identity,admissionControl.sha256,admissionControl.identity,...(reconciledProof?[reconciledProof]:[])])))};
}

function retainedFiles(target) {
  const toolchain=require('../../../scripts/deploy/store-controller-toolchain.cjs');
  const desktopManifest=toolchain.desktopPath+'/package.json';
  const manifest=target.package===toolchain.legacyPath&&!fs.existsSync(path.join(target.directory,target.package,'package.json'))?desktopManifest:target.package+'/package.json';
  const names=[manifest,...(target.package === 'packages/desktop-app' ? ['.deploy-state/desktop-app-package.json'] : []),
    ...(target.package === 'packages/web-app' ? ['dist/index.html','dist/release.json','dist-app/index.html','dist-app/release.json'].map(name=>target.package+'/'+name) : [])];
  return JSON.stringify(names.map(name=>{
    const file=path.join(target.directory,name);
    let before;
    try { before=fs.lstatSync(file); } catch (error) { if(error.code==='ENOENT')return {name,absent:true}; throw error; }
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||before.mode&0o022||before.size>1048576||fs.realpathSync(file)!==file)throw Error('Retained receipt custody unavailable');
    const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try {
      const held=fs.fstatSync(fd),bytes=Buffer.alloc(before.size+1),length=fs.readSync(fd,bytes,0,bytes.length,0);
      // st_dev is a same-read race check, not a durable macOS volume identity:
      // the kernel can renumber it when this same VM boots after resizing.
      const volume=process.platform==='darwin'?retainedVolume(file,held.dev):undefined;
      const after=fs.lstatSync(file),last=fs.fstatSync(fd);
      const keys=['dev','ino','size','mode','uid','nlink','mtimeMs','ctimeMs'];
      if(length!==before.size||keys.some(key=>before[key]!==held[key]||held[key]!==after[key]||held[key]!==last[key]))throw Error('Retained receipt changed');
      return {name,sha256:digest(bytes.subarray(0,length)),...Object.fromEntries(keys.map(key=>key==='dev'&&volume?['volumeUuid',volume]:[key,held[key]]))};
    } finally {fs.closeSync(fd);}
  }));
}
/** One separate occurrence per logical target. No original state or checkout is
 * replaced. Its package lane owns mutations; other lanes read committed rows. */
function createBuildJournal(stateDirectory, readOnly = false) {
  if (readOnly && !fs.existsSync(stateDirectory)) return undefined;
  privateDirectory(stateDirectory);
  const file = path.join(stateDirectory,'build-current.sqlite');
  if (readOnly) { try { fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; } }
  else { try { fs.closeSync(fs.openSync(file,'wx',0o600)); } catch (error) { if (error.code !== 'EEXIST') throw error; } }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077 || fs.realpathSync(file) !== file) throw Error('Private build intent journal required');
  const database = new DatabaseSync(file,{readOnly});
  database.exec('PRAGMA busy_timeout=3000');
  try { if (!readOnly) database.exec(`PRAGMA synchronous=FULL; BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS attempts (target_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, request_bytes TEXT NOT NULL, signature TEXT NOT NULL, original_digest TEXT NOT NULL, retained_files TEXT NOT NULL, retained_failure TEXT NOT NULL, status TEXT NOT NULL, reason TEXT);
    CREATE TABLE IF NOT EXISTS attempt_events (sequence INTEGER PRIMARY KEY, target_id TEXT NOT NULL, occurred_at TEXT NOT NULL, kind TEXT NOT NULL, record_bytes TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS attempt_events_target_kind ON attempt_events(target_id,kind,sequence);
    CREATE TABLE IF NOT EXISTS execution_sources (target_id TEXT PRIMARY KEY, source_commit TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS execution_generations (request_id TEXT PRIMARY KEY, target_id TEXT NOT NULL, source_commit TEXT);
    INSERT OR IGNORE INTO execution_generations(request_id,target_id,source_commit) SELECT a.request_id,a.target_id,e.source_commit FROM attempts a LEFT JOIN execution_sources e ON e.target_id=a.target_id;
    COMMIT;`); }
  catch(error) { try { database.exec('ROLLBACK'); } catch {} database.close();throw error; }
  const get = database.prepare('SELECT * FROM attempts WHERE target_id = ?');
  const executionSource = readOnly && !database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_sources'").get() ? undefined : database.prepare('SELECT source_commit FROM execution_sources WHERE target_id = ?');
  const generation = database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='execution_generations'").get() ? database.prepare('SELECT target_id,source_commit FROM execution_generations WHERE request_id = ?') : undefined;
  const record = id => {
    const value = get.get(id);
    if (!value) return value;
    const selected = generation?.get(value.request_id);
    if (selected && selected.target_id !== id) throw Error('Original build generation binding required');
    return {...value, execution_source:selected ? selected.source_commit ?? undefined : executionSource?.get(id)?.source_commit};
  };
  const transaction = action => {
    database.exec('BEGIN IMMEDIATE');
    try { const result=action();database.exec('COMMIT');return result; }
    catch(error) { database.exec('ROLLBACK');throw error; }
  };
  return {
    get: record,
    generatedInputPredecessor(targetId, requestId) {
      const selected=record(targetId);
      if(!selected || selected.request_id!==requestId || selected.status!=='preparing')throw Error('Original preparing generated-input owner required');
      const preparation=database.prepare("SELECT record_bytes FROM attempt_events WHERE target_id=? AND kind='closed-preparation-successor' ORDER BY sequence DESC LIMIT 1").get(targetId);
      if(preparation){const saved=JSON.parse(preparation.record_bytes);if(saved.successorRequestId===requestId){
        if(!['new-source-after-unstarted-preparation-v1','new-source-after-closed-source-preparation-v2'].includes(saved.kind))throw Error('Unknown preparation successor preserved');
        if(saved.kind==='new-source-after-closed-source-preparation-v2')validatePreparationCapture(saved.sourceCapture,saved.record,stateDirectory);
        return undefined;
      }}
      const row=database.prepare("SELECT record_bytes FROM attempt_events WHERE target_id=? AND kind='closed-command-successor' ORDER BY sequence DESC LIMIT 1").get(targetId);
      if(!row)return undefined;
      const event=JSON.parse(row.record_bytes);
      if(event.successorRequestId!==requestId)return undefined;
      const previous=event.record, request=parsePackageCdBuildRequest(previous?.request_bytes);
      const original=generation?.get(previous?.request_id);
      if(event.kind!=='new-desired-source-after-closed-command-v1' || !request || request.targetId!==targetId ||
          previous.target_id!==targetId || previous.request_id!==request.requestId || !['active','completed','superseded'].includes(previous.status) ||
          !original || original.target_id!==targetId || original.source_commit!==event.executionSource || !/^[a-f0-9]{40}$/.test(event.executionSource||''))throw Error('Original previous generated-input capture unavailable');
      const predecessor={request,sourceCommit:event.executionSource,recordSha256:digest(Buffer.from(JSON.stringify(previous))),eventSha256:digest(Buffer.from(row.record_bytes))};
      if(event.failedOccurrence?.sourceCommit!==undefined&&event.failedOccurrence.sourceCommit!==event.executionSource){
        try{return {...predecessor,...closedGeneratedInputSource(stateDirectory,targetId,request,event,parsePackageCdBuildRequest(selected.request_bytes)?.buildSourceCommit),generationSourceCommit:event.executionSource};}
        catch{return undefined;} // Unknown archived provenance disables only this optional donor.
      }
      return predecessor;
    },
    // Original closed successors authorize dependency-only consideration. The
    // current and newest closed predecessor stay protected. Indexed pages and
    // exact-request lookup do not turn retained audit history into a quota.
    closedDependencyCaptures(targetId,{requestId,beforeSequence}={}) {
      const selected=record(targetId);
      if(!selected)return undefined;
      const currentRequest=parsePackageCdBuildRequest(selected.request_bytes);
      if(!currentRequest||currentRequest.targetId!==targetId||currentRequest.requestId!==selected.request_id)throw Error('Original capture current binding required');
      if(requestId!==undefined&&!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId))throw Error('Exact capture request required');
      if(beforeSequence!==undefined&&(!Number.isSafeInteger(beforeSequence)||beforeSequence<1))throw Error('Original bounded capture cursor required');
      const newest=database.prepare("SELECT sequence,record_bytes FROM attempt_events WHERE target_id=? AND kind='closed-command-successor' ORDER BY sequence DESC LIMIT 1").get(targetId);
      const readEntry=row=>{
        const e=JSON.parse(row.record_bytes),previous=e.record,request=parsePackageCdBuildRequest(previous?.request_bytes),original=generation?.get(previous?.request_id);
        if(e.kind!=='new-desired-source-after-closed-command-v1'||!request||request.targetId!==targetId||previous.target_id!==targetId||request.requestId!==previous.request_id||!['active','completed','superseded'].includes(previous.status)||!original||original.target_id!==targetId||e.executionSource!==original.source_commit||!/^[a-f0-9]{40}$/.test(e.executionSource||''))throw Error('Unknown closed capture successor');
        // Reusable workspaces belong to the target, not a historical request.
        if(sourceLayout.readSourceLayout(stateDirectory,targetId,request.requestId))return null;
        const closed=closedGeneratedInputSource(stateDirectory,targetId,request,e,e.failedOccurrence?.nextSource);
        return {sequence:row.sequence,requestId:request.requestId,directory:path.join(sourceLayout.attemptRoot(stateDirectory,targetId,request.requestId),'source'),generationSourceCommit:e.executionSource,...closed,eventSha256:digest(Buffer.from(row.record_bytes)),event:e};
      };
      const donor=newest?readEntry(newest):undefined;
      const rows=requestId===undefined?
        database.prepare("SELECT sequence,record_bytes FROM attempt_events WHERE target_id=? AND kind='closed-command-successor' AND sequence<? ORDER BY sequence DESC LIMIT 65").all(targetId,beforeSequence??Number.MAX_SAFE_INTEGER):
        database.prepare("SELECT sequence,record_bytes FROM attempt_events WHERE target_id=? AND kind='closed-command-successor' AND CASE WHEN json_valid(record_bytes) THEN json_extract(record_bytes,'$.record.request_id') ELSE NULL END=? LIMIT 2").all(targetId,requestId);
      if(requestId!==undefined&&rows.length>1)throw Error('Duplicate original capture successor');
      const page=rows.slice(0,64),chain=page.map(readEntry).filter(Boolean);
      if(new Set(chain.map(c=>c.requestId)).size!==chain.length||requestId!==undefined&&chain.some(c=>c.requestId!==requestId))throw Error('Original closed capture identity changed');
      if(JSON.stringify(record(targetId))!==JSON.stringify(selected))throw Error('Capture selection changed while reading original successors');
      return {kind:'aglit-package-cd-closed-dependency-captures-v1',version:1,targetId,currentRequestId:currentRequest.requestId,donorRequestId:donor?.requestId??null,currentRecordSha256:digest(Buffer.from(JSON.stringify(selected))),hasMore:rows.length>64,nextBeforeSequence:page.at(-1)?.sequence??null,chain};
    },
    claim(request, signature, bytes, files, failure) {
      return transaction(()=>{
        database.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)').run(request.targetId,request.requestId,JSON.stringify(request),signature,digest(bytes),files,JSON.stringify(failure),'preparing');
        database.prepare('INSERT INTO execution_generations VALUES (?, ?, NULL)').run(request.requestId,request.targetId);
        return record(request.targetId);
      });
    },
    replaceUnstartedStale(previous,request,signature,bytes,files,failure) {
      return transaction(()=>{
        if(JSON.stringify(record(request.targetId))!==JSON.stringify(previous)||previous.status!=='blocked'||previous.reason!=='stale-state'||previous.execution_source)throw Error('Unstarted stale build intent required');
        const prior=parsePackageCdBuildRequest(previous.request_bytes);
        if(!prior||prior.targetId!==request.targetId||prior.requestId!==previous.request_id||prior.requestId===request.requestId)throw Error('Original stale intent identity required');
        try{fs.lstatSync(paths({stateDirectory}, {id:request.targetId},prior).root);throw Error('Retained attempt must be preserved');}catch(error){if(error.code!=='ENOENT')throw error;}
        database.prepare('INSERT INTO attempt_events (target_id,occurred_at,kind,record_bytes) VALUES (?,?,?,?)').run(request.targetId,new Date().toISOString(),'operator-replaced-unstarted-stale-intent',JSON.stringify({record:previous,successorRequestId:request.requestId}));
        database.prepare("UPDATE attempts SET request_id=?,request_bytes=?,signature=?,original_digest=?,retained_files=?,retained_failure=?,status='preparing',reason=NULL WHERE target_id=?").run(request.requestId,JSON.stringify(request),signature,digest(bytes),files,JSON.stringify(failure),request.targetId);
        database.prepare('INSERT INTO execution_generations VALUES (?, ?, NULL)').run(request.requestId,request.targetId);
      });
    },
    rejectStale(request, signature, bytes, files) {
      // A rebuilt device has no retained failure for an old operator intent.
      // Record its rejection atomically without inventing an earlier failure.
      return transaction(()=>{
        database.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(request.targetId,request.requestId,JSON.stringify(request),signature,digest(bytes),files,'null','blocked','stale-state');
        database.prepare('INSERT INTO execution_generations VALUES (?, ?, NULL)').run(request.requestId,request.targetId);
        return record(request.targetId);
      });
    },
    prepareAgain(request, signature, bytes, files, failure) {
      const previous=get.get(request.targetId);
      if (!previous || previous.request_id!==request.requestId || previous.status!=='blocked' || previous.reason!=='native-work-active') throw Error('Original queued build unavailable');
      database.exec('BEGIN IMMEDIATE');
      try {
        database.prepare('INSERT INTO attempt_events (target_id,occurred_at,kind,record_bytes) VALUES (?,?,?,?)').run(request.targetId,new Date().toISOString(),'requeue-unstarted-path-observation',JSON.stringify(previous));
        database.prepare("UPDATE attempts SET signature=?,original_digest=?,retained_files=?,retained_failure=?,status='preparing',reason=NULL WHERE target_id=?").run(signature,digest(bytes),files,JSON.stringify(failure),request.targetId);
        database.exec('COMMIT');
      } catch(error) { database.exec('ROLLBACK'); throw error; }
    },
    operatorRequest(targetId) {
      const current=record(targetId);
      if (!current) throw Error('Original build intent required');
      const latest=database.prepare('SELECT sequence,record_bytes FROM attempt_events WHERE target_id=? AND kind=? ORDER BY sequence DESC LIMIT 1');
      const last=['closed-build-successor','closed-publication-successor','closed-command-successor','closed-preparation-successor'].map(kind=>latest.get(targetId,kind)).filter(Boolean).sort((a,b)=>b.sequence-a.sequence)[0];
      const previous=last && JSON.parse(last.record_bytes);
      if (previous && previous.successorRequestId!==current.request_id) throw Error('Original build successor grant chain changed');
      return parsePackageCdBuildRequest(previous ? JSON.stringify(previous.operatorRequest) : current.request_bytes);
    },
    commandSuccessor(previous,request,signature,archive,assertUnchanged) {
      return transaction(()=>{
        if (JSON.stringify(record(request.targetId))!==JSON.stringify(previous) || !['active','completed','superseded'].includes(previous.status) || request.requestId===previous.request_id) throw Error('Original failed command changed before successor admission');
        assertUnchanged();
        if(JSON.stringify(this.completedStagePlan(request.targetId)??null)!==JSON.stringify(archive.completedStagePlan))throw Error('Original stage-plan archive changed');
        database.prepare('INSERT INTO attempt_events (target_id,occurred_at,kind,record_bytes) VALUES (?,?,?,?)').run(request.targetId,new Date().toISOString(),'closed-command-successor',JSON.stringify({...archive,record:previous,executionSource:previous.execution_source,successorRequestId:request.requestId}));
        database.prepare("UPDATE attempts SET request_id=?,request_bytes=?,signature=?,status='preparing',reason=NULL WHERE target_id=?").run(request.requestId,JSON.stringify(request),signature,request.targetId);
        database.prepare('INSERT INTO execution_generations VALUES (?, ?, NULL)').run(request.requestId,request.targetId);
        return record(request.targetId);
      });
    },
    preparationSuccessor(previous,request,signature,proof,assertUnchanged,sourceCapture) {
      return transaction(()=>{
        if(JSON.stringify(record(request.targetId))!==JSON.stringify(previous)||previous.status!=='blocked'||previous.reason!=='preparation-failed')throw Error('Original preparation changed');
        if(sourceCapture)validatePreparationCapture(sourceCapture,previous,stateDirectory);
        assertUnchanged();
        const operatorRequest=this.operatorRequest(request.targetId);
        database.prepare('INSERT INTO attempt_events (target_id,occurred_at,kind,record_bytes) VALUES (?,?,?,?)').run(request.targetId,new Date().toISOString(),'closed-preparation-successor',JSON.stringify({kind:sourceCapture?'new-source-after-closed-source-preparation-v2':'new-source-after-unstarted-preparation-v1',record:previous,operatorRequest,nativeClosure:proof,...(sourceCapture?{sourceCapture}:{}),successorRequestId:request.requestId}));
        database.prepare("UPDATE attempts SET request_id=?,request_bytes=?,signature=?,status='preparing',reason=NULL WHERE target_id=?").run(request.requestId,JSON.stringify(request),signature,request.targetId);
        database.prepare('INSERT INTO execution_generations VALUES (?, ?, NULL)').run(request.requestId,request.targetId);
      });
    },
    completedStagePlan(targetId) {
      const saved=database.prepare("SELECT record_bytes FROM attempt_events WHERE target_id=? AND kind='completed-stage-plan-adopted' ORDER BY sequence DESC LIMIT 1").get(targetId);
      const event=saved && JSON.parse(saved.record_bytes);
      return event?.requestId===record(targetId)?.request_id?event:undefined;
    },
    adoptStagePlan(previous,event,assertUnchanged) {
      return transaction(()=>{
        if(JSON.stringify(record(previous.target_id))!==JSON.stringify(previous) || previous.status!=='completed' || this.completedStagePlan(previous.target_id))throw Error('Original completed build plan changed');
        assertUnchanged();
        database.prepare('INSERT INTO attempt_events (target_id,occurred_at,kind,record_bytes) VALUES (?,?,?,?)').run(previous.target_id,new Date().toISOString(),'completed-stage-plan-adopted',JSON.stringify(event));
      });
    },
    selectSource(targetId, sourceCommit,requestId) {
      if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw Error('Integrated execution source required');
      const current=record(targetId);
      if (!current || requestId && current.request_id!==requestId || current.execution_source && current.execution_source!==sourceCommit) throw Error('Build generation source cannot be replaced');
      database.prepare('UPDATE execution_generations SET source_commit=? WHERE request_id=? AND target_id=? AND source_commit IS NULL').run(sourceCommit,current.request_id,targetId);
    },
    finish(targetId, phase, reason,requestId) {
      if (requestId && record(targetId)?.request_id!==requestId) throw Error('Original build generation required');
      database.prepare('UPDATE attempts SET status = ?, reason = ? WHERE target_id = ?').run(phase,reason ?? null,targetId);
    },
    supersede(targetId, requestId) {
      const changed=database.prepare("UPDATE attempts SET status = 'superseded', reason = 'source-changed' WHERE target_id = ? AND request_id = ? AND status = 'active'").run(targetId,requestId);
      if(changed.changes !== 1)throw Error('Original active build intent changed before supersession');
    },

    close() { database.close(); },
  };
}
function context(config, target, journal) {
  const record = journal?.get(target.id);
  if (!record) return {target, stateFile:originalFile(config,target)};
  const request = parsePackageCdBuildRequest(record.request_bytes);
  if (!request || request.targetId !== target.id) throw Error('Original new-build binding unavailable');
  const attempt = paths(config,target,request);
  const failure=JSON.parse(record.retained_failure);
  const retainedFailure=failure===null && record.status==='blocked' && record.reason==='stale-state' ? undefined : parseRetainedFailure(failure);
  return {target:continuesQueue(record) ? {...target,directory:attempt.directory,...(target.package === 'packages/public-api' ? {buildScript:'build'} : {})} : target,
    stateFile:continuesQueue(record) ? attempt.stateFile : originalFile(config,target), record, request,
    buildCurrent:{...status(record),sourceCommit:record.execution_source || request.buildSourceCommit}, retainedFailure,
    executionSource:record.execution_source || request.buildSourceCommit};

}
function originalQueueContext(current) {
  // Rejection of an old operator intent does not own a rebuilt device's
  // original checkout. Keep its durable report, but let ordinary gated work run.
  if (current.record?.status==='blocked' && current.record.reason==='stale-state') return {...current,record:undefined};
  return current;
}
function writeExclusive(file, value) {
  const fd = fs.openSync(file,'wx',0o600);
  try { fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
// Only committed workspace manifests/configured inputs define the source
// closure. No include, path, branch or command is transported by an operator.
function includes(directory, source, target) {
  const files = git(directory,['ls-tree','-r','--name-only',source,'--','packages']).split('\n').filter(file => /^packages\/(?:[^/]+|sdk\/typescript|desktop-app\/store-controller)\/package\.json$/.test(file));
  const packages = new Map(files.map(file => {const pkg=JSON.parse(git(directory,['show',source+':'+file]));return [pkg.name,{directory:path.posix.dirname(file),pkg}];}));
  const selected = new Set(), visit = entry => {
    if (!entry || selected.has(entry.directory)) return;
    selected.add(entry.directory);
    for (const [name,version] of Object.entries({...entry.pkg.dependencies,...entry.pkg.devDependencies,...entry.pkg.optionalDependencies,...entry.pkg.peerDependencies})) {
      if (typeof version === 'string' && version.startsWith('workspace:')) { if (!packages.has(name)) throw Error('Workspace source closure unavailable'); visit(packages.get(name)); }
    }
  };
  const toolchain=require('../../../scripts/deploy/store-controller-toolchain.cjs');
  const packagePath=target.package===toolchain.legacyPath?toolchain.frozenPackageCommandPath(directory,source):target.package;
  visit([...packages.values()].find(entry => entry.directory === packagePath));
  if (!selected.has(packagePath)) throw Error('Package source closure unavailable');
  const fixed = ['scripts','patches','assets/icons','skills/aglit-product-architecture','packages/pipeline-app','packages/chrome-extension','packages/desktop-app','packages/host-app','packages/host-setup-shared','packages/web-app/public'];
  for (const name of fixed) visit([...packages.values()].find(entry=>entry.directory===name));
  // Archived Desktop releases imported the credential policy from the Host workspace.
  const credentialPolicy='customer-windows-guest-credential-policy.schema.json';
  const currentCredentialPolicy='packages/desktop-app/schema/'+credentialPolicy;
  const archivedCredentialPolicy='packages/host-app/schema/'+credentialPolicy;
  const desktopHostInputs = target.package === 'packages/desktop-app' ? [
    'packages/desktop-app/store-controller/managed-viewer-route-policy.ts',
    git(directory,['ls-tree',source,'--',currentCredentialPolicy])?currentCredentialPolicy:archivedCredentialPolicy,
  ] : [];
  for (const name of desktopHostInputs) {
    if (!/^100644 blob [a-f0-9]{40}\t/.test(git(directory,['ls-tree',source,'--',name]))) throw Error('Desktop shared Host source closure unavailable');
  }
  // The Mac new-source queue must materialize the same non-package compiler
  // inputs already declared by native release admission, not a second list.
  const desktopReleaseInputs=process.platform==='darwin' && target.package==='packages/desktop-app'
    ? require('../../../scripts/deploy/package-release-inputs.cjs').releaseInputs('desktop-app','mac',name=>JSON.parse(git(directory,['show',source+':'+name]))) : [];
  // All workspace manifests keep filtered frozen-lockfile resolution complete;
  // their unselected executable sources/dependencies are not materialized.
  return [...new Set([...selected,...files,...fixed,...desktopHostInputs,...desktopReleaseInputs,...(target.inputs || [])])].filter(name => git(directory,['ls-tree',source,'--',name]));
}
async function prepareReusableSource({config,target,repository,directory,sourceCommit,assertClaim,assertReusable}){
  const capacity=storage.configuration(repository,config.stateDirectory);
  const run=async(command,args,{cwd,maxBuffer})=>{
      const chunks=[];let size=0,overflow=false;
      await storage.run(command,args,{cwd,stdio:'inherit',shell:false,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}},capacity,assertClaim,(stream,chunk)=>{
        if(stream!=='stdout')return;size+=chunk.length;if(size>maxBuffer)overflow=true;else chunks.push(chunk);
      },false);
      if(overflow)throw Error('Bounded reusable Git output required');
      return {stdout:Buffer.concat(chunks).toString('utf8')};
    };
  return require('../src/pipeline-build-source.cjs').prepareBuildSource({repository,directory,sourceCommit,sourcePaths:includes(repository,sourceCommit,target),
    owner:'package-cd:'+target.id,run,mkdir:async parent=>{fs.mkdirSync(parent,{recursive:true,mode:0o700});privateDirectory(parent);},assertReusable});
}
/** Ordinary cycles must advance the same source through its owner receipt too.
 * This neither grants a command nor migrates any legacy captured checkout. */
async function advanceReusableSource({config,target,stateFile,sourceCommit,assertClaim,assertReusable}){
  const requestId=path.basename(path.dirname(stateFile));
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId))return false;
  const layout=sourceLayout.readSourceLayout(config.stateDirectory,target.id,requestId);
  if(!layout)return false;
  if(stateFile!==path.join(sourceLayout.attemptRoot(config.stateDirectory,target.id,requestId),'state.json')||target.directory!==layout.directory||
      typeof assertClaim!=='function'||typeof assertReusable!=='function'||!/^[a-f0-9]{40}$/.test(sourceCommit))throw Error('Bound ordinary reusable source required');
  const reusable=require('../src/pipeline-build-source.cjs');
  const previous=reusable.validateBuildSourceReceipt(JSON.parse(privateStateBytes(path.join(path.dirname(layout.directory),'source-owner.json'))));
  if(previous.directory!==layout.directory||previous.owner!=='package-cd:'+target.id||git(layout.directory,['rev-parse','HEAD'])!==previous.sourceCommit)throw Error('Original reusable source receipt changed');
  const repository=durableRepository({directory:previous.repository}).directory;
  assertClaim();
  if(sourceCommit!==previous.sourceCommit){
    await assertReusable(previous);assertClaim();
    await storage.run('git',['fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','--no-write-fetch-head','origin',sourceCommit],
      {cwd:repository,stdio:'inherit',shell:false,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}},storage.configuration(repository,config.stateDirectory),assertClaim);
    git(repository,['merge-base','--is-ancestor',previous.sourceCommit,sourceCommit]);
  }
  await prepareReusableSource({config,target,repository,directory:layout.directory,sourceCommit,assertClaim,assertReusable});
  return true;
}
async function admitBuild({config,target,request,journal,signature,recoveryJournal,readState,publish,sourceCommit,buildGate,assertClosedCommandPredecessor}) {
  request = parsePackageCdBuildRequest(JSON.stringify(request));
  if (!request) return;
  const existing=journal.get(target.id), attempt=paths(config,target,request);
  // Earlier controllers permanently blocked an untouched request when Nx or an
  // editor referenced its retained checkout. Preserve that decision in history,
  // and only requeue when no source preparation or build state ever existed.
  const requeue=existing?.status==='blocked' && existing.reason==='native-work-active' && existing.request_id===request.requestId &&
    existing.request_bytes===JSON.stringify(request) && !fs.existsSync(attempt.root);
  const bytes = originalBytes(config,target), state = JSON.parse(bytes);
  // Failed replacements use ordinary enabled progression; paused replacements
  // retain the exact disabled revision contract. Both require native closure.
  const failedReplacement=request.expectedBuildRevision===undefined&&['attention','build-failed'].includes(state.phase)&&buildGate?.enabled===true;
  const replaceStale=(request.expectedBuildRevision!==undefined||failedReplacement)&&existing?.status==='blocked'&&existing.reason==='stale-state'&&existing.request_id!==request.requestId&&!existing.execution_source&&!fs.existsSync(paths(config,target,parsePackageCdBuildRequest(existing.request_bytes)).root);
  if (existing && !requeue && !replaceStale) return;
  // A held Build can retain a real closed failure. Its operator selects a NEW
  // isolated source while keeping the gate disabled; resuming the old checkout
  // or merely observing a paused, never-started build grants no authority.
  const paused=request.expectedBuildRevision!==undefined&&target.id==='desktop-mac'&&state.phase==='paused'&&state.stage==='build'&&state.failureCommandClosed===true&&state.nativeClosureUnconfirmed!==true&&typeof state.error==='string'&&state.error.length>0&&buildGate?.enabled===false&&buildGate.revision===request.expectedBuildRevision;
  let reason,closureProof;
  const assertPredecessorClosure=()=>{
    const proof=assertClosedCommandPredecessor?.(state.sha,target.id,state.failedAt);
    if(!proof||proof.status!=='closed'||proof.target_id!==target.id||(proof.target_source_commit??proof.source_commit)!==state.sha||proof.successor_source!==sourceCommit||proof.exit_signal!==null||!Number.isSafeInteger(proof.worker_pid)||!proof.worker_birth||closureProof&&JSON.stringify(proof)!==JSON.stringify(closureProof))throw Error('Closed original command required');
    closureProof=proof;
  };
  if (!supported(config,target) || request.targetId !== target.id || (request.expectedBuildRevision!==undefined?!paused:!['attention','build-failed'].includes(state.phase)) || state.sha !== request.sourceCommit || state.stage !== request.stage || state.failedAt !== request.failedAt) reason='stale-state';
  else if(paused||replaceStale&&failedReplacement){
    try{
      assertPredecessorClosure();
    }catch{reason='reconciliation-unavailable';}
  }
  if (!reason && target.package === 'packages/web-app' && (state.failureCommandClosed !== true || !['build','default'].includes(state.stage))) reason='reconciliation-unavailable';
  if (!reason && (recoveryJournal.unresolved(target.id) || recoveryJournal.deferred(target.id))) reason='interrupted';
  const observed = !reason && await observeMaster(config,target);
  if (!reason && !observed) return;
  // A newer intent/head can arrive after this package worker was dispatched.
  // Leave it unclaimed for the next occurrence instead of poisoning it with
  // this worker's older immutable source selection.
  if (!reason && sourceCommit && sourceCommit !== observed.sourceCommit) return;
  if (!reason && git(target.directory,['rev-parse','HEAD']) !== request.sourceCommit) reason='source-changed';
  if (reason==='stale-state' && !['attention','build-failed'].includes(state.phase)) {
    if(replaceStale)return;
    if (requeue) journal.finish(target.id,'blocked',reason);
    else journal.rejectStale(request,signature,bytes,retainedFiles(target));
    await publish();
    return;
  }
  const retained = parseRetainedFailure({sourceCommit:request.sourceCommit,stage:request.stage,failedAt:request.failedAt,phase:state.phase,completedStages:state.completedStages || []});
  const files=retainedFiles(target);
  if (replaceStale) journal.replaceUnstartedStale(existing,request,signature,bytes,files,retained);
  else if (requeue) journal.prepareAgain(request,signature,bytes,files,retained);
  else journal.claim(request,signature,bytes,files,retained);
  await publish();
  if (reason) { journal.finish(target.id,'blocked',reason); return; }
  return prepareClaimedBuild({config,target,request,journal,bytes,files,observed,sourceCommit,readState,...(paused||replaceStale&&failedReplacement?{assertAdmission:assertPredecessorClosure}:{})});
}
// Both operator admission and an archived closed-build successor enter through
// the same durable preparing claim, object admission and reusable source preparation.
async function prepareClaimedBuild({config,target,request,journal,bytes,files,observed,sourceCommit,readState,predecessorSource,assertAdmission,assertPreparedSource,assertReusable}) {
  let attempt=paths(config,target,request),sharedMutation=false;
  const assertClaim=()=>{
    const current=journal.get(target.id);
    if (current?.request_id!==request.requestId || current.status!=='preparing') throw Error('Original preparing generation required');
    assertAdmission?.(!sharedMutation);
  };
  let preparationStep='admission';
  try {
    assertClaim();
    const repository = durableRepository(target);
    // Fetch only objects; no original refs, FETCH_HEAD, index, HEAD or files move.
    const capacity=storage.configuration(target.directory,config.stateDirectory);
    const executionSource=sourceCommit||observed.sourceCommit;
    if(!/^[a-f0-9]{40}$/.test(executionSource))throw Error('Complete integrated package source required');
    preparationStep='source-fetch';
    await storage.run('git',['fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','--no-write-fetch-head','origin',request.buildSourceCommit,observed.sourceCommit,executionSource],{cwd:repository.directory,stdio:'ignore',shell:false,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}},capacity,assertClaim);
    preparationStep='source-ancestry';
    for (const [ancestor,descendant] of [[request.sourceCommit,request.buildSourceCommit],[request.buildSourceCommit,executionSource],[executionSource,observed.sourceCommit],...(predecessorSource?[[predecessorSource,executionSource]]:[])]) {
      try { git(repository.directory,['merge-base','--is-ancestor',ancestor,descendant]); }
      catch { throw Object.assign(Error('Source integration changed'),{buildReason:'source-changed'}); }
    }
    if (git(repository.directory,['rev-parse',executionSource+'^{commit}']) !== executionSource || git(repository.directory,['rev-parse','--is-shallow-repository']) !== 'false') throw Error('Complete admitted source required');
    assertClaim();
    assertPreparedSource?.(repository.directory,executionSource);
    journal.selectSource(target.id,executionSource,request.requestId);
    preparationStep='attempt-allocation';
    for (const parent of [path.dirname(path.dirname(attempt.root)),path.dirname(attempt.root),attempt.root]) {
      if (!fs.existsSync(parent)) fs.mkdirSync(parent,{mode:0o700}); privateDirectory(parent);
    }
    preparationStep='selected-inputs';
    // New attempts share source, node_modules and compiler caches. Old in-flight
    // captures remain readable at their original path and are never migrated.
    if(fs.existsSync(attempt.directory)&&!attempt.layout)throw Error('Existing source capture must retain its original owner');
    const reusable=require('../src/pipeline-build-source.cjs');
    const directory=reusable.buildSourceDirectory(sourceLayout.cacheRoot(target.id));
    if(!attempt.layout)sourceLayout.writeSourceLayout(config.stateDirectory,target.id,request.requestId,executionSource,directory);
    attempt=paths(config,target,request);
    if(attempt.layout.sourceCommit!==executionSource||attempt.directory!==directory)throw Error('Reusable build source selection changed');
    preparationStep='source-materialization';
    const prepared=await prepareReusableSource({config,target,repository:repository.directory,directory,sourceCommit:executionSource,assertClaim,
      assertReusable:async previous=>{
        assertClaim();
        if(previous){
          if(previous.owner!=='package-cd:'+target.id)throw Error('Original reusable target owner required');
          // A native predecessor closure, not a terminal state marker, permits
          // moving this shared source. Existing admission retains lane custody.
          if(typeof assertAdmission!=='function'&&typeof assertReusable!=='function')throw Error('Reusable source predecessor closure required');
        }
        await assertReusable?.(previous);assertClaim();sharedMutation=true;
      }});
    writeExclusive(path.join(attempt.root,'reusable-source.json'),prepared);
    assertClaim();
    preparationStep='final-source-admission';
    if (git(attempt.directory,['rev-parse','HEAD']) !== executionSource || digest(originalBytes(config,target)) !== digest(bytes) || retainedFiles(target) !== files || git(target.directory,['rev-parse','HEAD']) !== request.sourceCommit || readState().sha !== request.sourceCommit) throw Error('Original occurrence changed during source preparation');
    writeExclusive(attempt.stateFile,{});
    journal.finish(target.id,'active',undefined,request.requestId);
  } catch (error) {
    journal.finish(target.id,'blocked',error.nativeClosureUnconfirmed ? 'interrupted' : error.buildReason === 'source-changed' ? 'source-changed' : 'preparation-failed',request.requestId);
    console.error(`${target.id}: Source preparation failed at ${preparationStep}; retained attempt ${request.requestId}`);
    // Fixed typed fields identify pre-materialization failures without exposing
    // Git output, command arguments, credentials or arbitrary exception text.
    console.error(JSON.stringify({kind:'package-cd-source-preparation-failure-v1',targetId:target.id,requestId:request.requestId,step:preparationStep,
      capacityReason:['configuration','inventory','low-space','guest-reserve','stale-frame','future-frame','malformed-frame','disk-identity','trust-pin','ssh-error','ssh-exit','ssh-stderr','route-unavailable'].includes(error.capacityReason)?error.capacityReason:null,
      exitCode:Number.isSafeInteger(error.packageCommandExitCode)?error.packageCommandExitCode:null,
      commandStarted:typeof error.packageCommandStarted==='boolean'?error.packageCommandStarted:null,
      commandClosed:typeof error.packageCommandClosed==='boolean'?error.packageCommandClosed:null,
      nativeClosureUnconfirmed:error.nativeClosureUnconfirmed===true}));
    if(error.nativeClosureUnconfirmed)throw error;
  }
}
/** A newer affected integrated source is a NEW occurrence, never Retry or
 * success of a failed command. The caller supplies fresh gates, capacity,
 * affected-source admission and the actual held package lane closure callback.
 * No-record targets retain their checkout and enter normal exact fetch/FF;
 * existing fresh intents retain their original grant and allocate a new UUID. */
async function admitLatestCommandSuccessor({config,target,journal,signature,recoveryJournal,packageSourceCommit,publish,assertClosedCommandPredecessor,assertCurrentTargetPreparation,serialOwner,shouldStop}) {
  if (!['darwin','win32'].includes(process.platform) || config.branch!=='master' || !/^[a-f0-9]{40}$/.test(packageSourceCommit||'') || shouldStop?.()) return false;
  if (!recoveryJournal || typeof publish!=='function' || signature!==planSignature(config,target)) throw Error('Bound closed command admission required');
  if (recoveryJournal.unresolved(target.id) || recoveryJournal.deferred(target.id)) return false;
  const current=originalQueueContext(context(config,target,journal)),record=current.record;
  if (record && !['active','completed','superseded'].includes(record.status)) return false;
  if (record) {
    targetForSignature(config,target,record.signature);
    assertActive(config,target,journal,record.signature);
  }
  const observed=await observeIntegratedMaster(config,current.target);
  if (!observed || observed.sourceCommit!==packageSourceCommit || shouldStop?.()) return false;
  storage.assertCapacity(storage.configuration(target.directory,config.stateDirectory));
  const assertRecoveryClosed=(historicalRecovery,failedSource)=>{
    if(recoveryJournal.unresolved(target.id)||recoveryJournal.deferred(target.id))throw Error('Original recovery custody changed');
    if(historicalRecovery!==undefined){
      const status=parsePackageCdRecoveryStatus(historicalRecovery),record=recoveryJournal.get(status.requestId);
      const request=record&&parsePackageCdRecoveryRequest(record.request_bytes);
      if(status.status!=='completed'||status.reason!==undefined||!record||record.status!=='completed'||record.reason!==null||
          record.request_id!==status.requestId||record.target_id!==target.id||record.completed_at!==status.completedAt||
          !request||request.requestId!==status.requestId||request.targetId!==target.id||request.requestedAt!==status.requestedAt||
          !/^[a-f0-9]{40}$/.test(failedSource||'')||request.sourceCommit!==failedSource)throw Error('Original completed recovery journal differs');
    }
  };
  const failure=await preserveClosedCommandFailure({config,target:current.target,stateFile:current.stateFile,nextSource:packageSourceCommit,
    assertClosedCommandPredecessor,assertCurrentTargetPreparation,serialOwner,assertRecoveryClosed});
  if (!failure || shouldStop?.()) return false;
  if (!record) return {ordinary:failure};
  // The immutable original operator grant remains the admission root, even if
  // this later failed command belongs to a subsequent ordinary source cycle.
  const operatorRequest=journal.operatorRequest(target.id),original=originalBytes(config,target),originalState=JSON.parse(original),files=retainedFiles(target);
  for (const name of ['targetId','sourceCommit','stage','failedAt']) if(operatorRequest[name]!==current.request[name])throw Error('Original operator build grant changed');
  if(originalState.sha!==operatorRequest.sourceCommit || originalState.stage!==operatorRequest.stage || originalState.failedAt!==operatorRequest.failedAt ||
      !['attention','build-failed'].includes(originalState.phase))throw Error('Original retained failed occurrence changed');
  const stagePlan=journal.completedStagePlan(target.id)??null;
  const assertUnchanged=(inspectSource=true)=>{
    failure.assertUnchanged(inspectSource);
    if (digest(originalBytes(config,target))!==record.original_digest || retainedFiles(target)!==record.retained_files ||
        inspectSource && git(target.directory,['rev-parse','HEAD'])!==operatorRequest.sourceCommit)throw Error('Original retained grant changed');
    assertRecoveryClosed();
  };
  assertUnchanged();
  // A later completed-context source must descend from the exact immutable
  // generation that originally produced this context. New source ancestry is
  // checked again by normal watched preparation before any package command.
  git(current.target.directory,['merge-base','--is-ancestor',current.executionSource,failure.sourceCommit]);
  const request=parsePackageCdBuildRequest(JSON.stringify({...operatorRequest,requestId:randomUUID(),buildSourceCommit:packageSourceCommit,requestedAt:new Date().toISOString()}));
  const {assertUnchanged:unused,...archivedFailure}=failure;
  journal.commandSuccessor(record,request,signature,{kind:'new-desired-source-after-closed-command-v1',operatorRequest,failedOccurrence:archivedFailure,completedStagePlan:stagePlan},()=>assertUnchanged(false));
  await publish();
  await prepareClaimedBuild({config,target,request,journal,bytes:original,files,observed,sourceCommit:packageSourceCommit,
    readState:()=>JSON.parse(originalBytes(config,target)),predecessorSource:failure.sourceCommit,assertAdmission:inspectSource=>assertUnchanged(inspectSource!==false)});
  return {fresh:true};
}
// This private journal contract grants neither execution nor source disposal.
const preparationCaptureFields=['kind','targetId','requestId','sourceCommit','directory','branch','common','gitFileSha256','identitySha256','controls'];
function validatePreparationCapture(value,record,stateDirectory) {
  const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
  if(!value||Object.keys(value).sort().join(',')!==preparationCaptureFields.slice().sort().join(',')||!['retained-failed-source-preparation-v1','retained-reusable-source-preparation-v1'].includes(value.kind)||
      value.targetId!==record.target_id||value.requestId!==record.request_id||value.sourceCommit!==record.execution_source||!sha(value.identitySha256)||
      !Array.isArray(value.controls)||value.controls.length>3||new Set(value.controls.map(v=>v?.name)).size!==value.controls.length||
      value.controls.some(v=>!v||Object.keys(v).sort().join(',')!=='name,sha256'||!['preparation-failure.json','generated-input-reuse.json','source-layout.json','reusable-source.json'].includes(v.name)||!sha(v.sha256)))throw Error('Exact retained preparation capture required');
  if(value.kind==='retained-reusable-source-preparation-v1'){
    const layout=sourceLayout.readSourceLayout(stateDirectory,record.target_id,record.request_id);
    if(!layout||layout.sourceCommit!==value.sourceCommit||layout.directory!==value.directory||value.branch!==null||value.common!==null||value.gitFileSha256!==null||
        !value.controls.some(v=>v.name==='source-layout.json')||value.controls.some(v=>!['source-layout.json','reusable-source.json','preparation-failure.json'].includes(v.name)))throw Error('Original reusable preparation controls required');
  }
  else if(value.directory===null){if(value.branch!==null||value.common!==null||value.gitFileSha256!==null||value.controls.some(v=>v.name!=='preparation-failure.json'))throw Error('Uncreated preparation capture changed');}
  else if(value.directory!==path.join(sourceLayout.attemptRoot(stateDirectory,record.target_id,record.request_id),'source')||typeof value.common!=='string'||!path.isAbsolute(value.common)||
      value.branch!=='codex/package-cd-'+record.target_id+'-'+record.request_id||!sha(value.gitFileSha256))throw Error('Original partial checkout binding required');
}
/** Read-only snapshot, not native closure proof. The actual package lease owner
 * must still qualify the closed predecessor and the retained operator grant. */
function snapshotPreparationSource(config,target,current) {
  const attempt=paths(config,target,current.request);
  // Object fetch precedes attempt allocation. A closed failure there has no
  // capture to preserve; still require the original private target parent.
  privateDirectory(path.dirname(attempt.root));
  try{fs.lstatSync(attempt.root);}catch(error){if(error.code==='ENOENT')return undefined;throw error;}
  privateDirectory(attempt.root);
  const names=fs.readdirSync(attempt.root).sort();
  if(!names.length)return undefined;
  if(names.some(name=>!(attempt.layout?['source-layout.json','reusable-source.json','preparation-failure.json']:['source','preparation-failure.json','generated-input-reuse.json']).includes(name)))throw Error('Unknown preparation inputs preserved');
  const identity=s=>['dev','ino','uid','mode','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k]));
  const stamps=[identity(fs.lstatSync(attempt.root,{bigint:true}))];
  const read=file=>{
    const before=fs.lstatSync(file,{bigint:true});
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.uid!==BigInt(process.getuid())||(before.mode&0o022n)||before.size>1048576n||fs.realpathSync(file)!==file)throw Error('Original preparation control required');
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{const bytes=Buffer.alloc(Number(before.size)+1),count=fs.readSync(fd,bytes,0,bytes.length,0);
      if(BigInt(count)!==before.size||JSON.stringify(identity(before))!==JSON.stringify(identity(fs.fstatSync(fd,{bigint:true})))||JSON.stringify(identity(before))!==JSON.stringify(identity(fs.lstatSync(file,{bigint:true}))))throw Error('Preparation control changed');
      stamps.push(identity(before));return digest(bytes.subarray(0,count));
    }finally{fs.closeSync(fd);}
  };
  const controls=names.filter(name=>name!=='source').map(name=>({name,sha256:read(path.join(attempt.root,name))}));
  let directory=attempt.layout?.directory??null,branch=null,common=null,gitFileSha256=null;
  if(names.includes('source')){
    ownedRepository(attempt.directory);directory=attempt.directory;
    stamps.push(identity(fs.lstatSync(directory,{bigint:true})));gitFileSha256=read(path.join(directory,'.git'));
    common=path.join(durableRepository(target).directory,'.git');
    branch=git(directory,['symbolic-ref','--short','HEAD']);
    if(git(directory,['rev-parse','--show-toplevel'])!==directory||git(directory,['rev-parse','--path-format=absolute','--git-common-dir'])!==common||
        git(directory,['rev-parse','HEAD'])!==current.executionSource||branch!=='codex/package-cd-'+target.id+'-'+current.request.requestId)throw Error('Partial preparation source changed');
  }
  const capture={kind:attempt.layout?'retained-reusable-source-preparation-v1':'retained-failed-source-preparation-v1',targetId:target.id,requestId:current.request.requestId,sourceCommit:current.executionSource,directory,branch,common,gitFileSha256,identitySha256:digest(Buffer.from(JSON.stringify(stamps))),controls};
  validatePreparationCapture(capture,current.record,config.stateDirectory);return capture;
}
// A closed source-preparation failure never admitted a package command. Keep
// its provenance intact and prepare the admitted source for a new commit.
async function admitLatestPreparationSuccessor({config,target,journal,signature,recoveryJournal,packageSourceCommit,publish,assertClosedPreparationPredecessor,shouldStop}) {
  if(process.platform!=='darwin'||config.branch!=='master'||!/^[a-f0-9]{40}$/.test(packageSourceCommit||'')||shouldStop?.())return false;
  const current=context(config,target,journal),record=current.record;
  if(record?.status!=='blocked'||record.reason!=='preparation-failed'||current.executionSource===packageSourceCommit)return false;
  if(typeof assertClosedPreparationPredecessor!=='function'||signature!==record.signature||signature!==planSignature(config,target))return false;
  const sourceCapture=snapshotPreparationSource(config,target,current);
  const unchanged=()=>{
    if(shouldStop?.()||recoveryJournal.unresolved(target.id)||recoveryJournal.deferred(target.id))throw Error('Original preparation recovery remains unresolved');
    if(JSON.stringify(snapshotPreparationSource(config,target,current))!==JSON.stringify(sourceCapture)||digest(originalBytes(config,target))!==record.original_digest||retainedFiles(target)!==record.retained_files||git(target.directory,['rev-parse','HEAD'])!==current.request.sourceCommit)
      throw Error('Closed preparation or retained source changed');
  };
  unchanged();
  const observed=await observeIntegratedMaster(config,target);
  if(!observed||observed.sourceCommit!==packageSourceCommit||shouldStop?.())return false;
  const operatorRequest=journal.operatorRequest(target.id),original=originalBytes(config,target);
  const request=parsePackageCdBuildRequest(JSON.stringify({...operatorRequest,requestId:randomUUID(),buildSourceCommit:packageSourceCommit,requestedAt:new Date().toISOString()}));
  const proof=await assertClosedPreparationPredecessor(current.executionSource,target.id,current.request.requestedAt);
  storage.assertCapacity(storage.configuration(target.directory,config.stateDirectory));
  unchanged();
  journal.preparationSuccessor(record,request,signature,proof,unchanged,sourceCapture);
  await publish();
  await prepareClaimedBuild({config,target,request,journal,bytes:original,files:record.retained_files,observed,sourceCommit:packageSourceCommit,
    readState:()=>JSON.parse(originalBytes(config,target)),predecessorSource:current.executionSource,
    assertReusable:async()=>{unchanged();if(JSON.stringify(await assertClosedPreparationPredecessor(current.executionSource,target.id,current.request.requestedAt))!==JSON.stringify(proof))throw Error('Original preparation predecessor closure changed');}});
  return true;
}
async function observeIntegratedMaster(config,target) {
  if(config.branch!=='master')return undefined;
  try {
    const {directory}=durableRepository(target);
    if(config.sourceReadTransport!==undefined)return {sourceCommit:require('../../../scripts/deploy/package-source-read-transport.cjs').observe(directory,'master',config.sourceReadTransport),checkedAt:new Date().toISOString()};
    const {stdout}=await exec('git',['ls-remote','--exit-code','origin','refs/heads/master'],{cwd:directory,encoding:'utf8',timeout:15000,maxBuffer:1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}});
    const match=/^([a-f0-9]{40})\trefs\/heads\/master$/.exec(stdout.trim());
    return match?{sourceCommit:match[1],checkedAt:new Date().toISOString()}:undefined;
  }catch{return undefined;}
}
/** A preparing outcome after process loss is never rerun or replaced. */
function reconcileBuild(config,target,journal,signature) {
  const current=context(config,target,journal);
  if (current.record?.status === 'preparing') journal.finish(target.id,'blocked','interrupted');
  else if(current.record?.status === 'active' && fs.existsSync(current.stateFile) && JSON.parse(privateStateBytes(current.stateFile)).supersededRelease !== undefined)
    supersedeBuild(config,target,journal,signature);
}
const completedPlanKeys=['version','targetId','requestId','recordSha256','requestSha256','fromSignature','toSignature','sourceCommit','completedAt','stateFile','archiveFile','stateSha256','nativeClosure'];
const instant=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
function planSignature(config,target) {
  return require('./package-cd.cjs').releaseSignature(config,target);
}
function completedPlanTarget(config,target) {
  return supported(config,target) && ['packages/public-api','packages/web-app'].includes(target.package) && JSON.stringify(target.stages)===JSON.stringify(['default','verify-production']);
}
function closedCompletion(proof,target,source,completedAt) {
  return proof?.owner===path.posix.basename(target.package) && proof.target_id===target.id && proof.status==='closed' && proof.exit_signal===null &&
    (proof.target_source_commit??proof.source_commit)===source && instant(proof.created_at) && instant(proof.finished_at) &&
    Date.parse(proof.created_at)<=Date.parse(completedAt) && Date.parse(completedAt)<=Date.parse(proof.finished_at) &&
    Number.isSafeInteger(proof.worker_pid) && proof.worker_pid>1 && typeof proof.worker_birth==='string' && proof.worker_birth.length>0;
}
function completedPlanState(state,current,config,target) {
  return state && state.id===target.id && state.package===target.package && state.phase==='idle' && /^[a-f0-9]{40}$/.test(state.sha||'') && state.sha===state.deployedSha &&
    JSON.stringify(state.completedStages)===JSON.stringify(['default']) && state.signature===planSignature(config,{...current.target,stages:['default']}) &&
    instant(state.startedAt) && instant(state.completedAt) && Date.parse(state.startedAt)<=Date.parse(state.completedAt) &&
    state.legacyPublicationSettlement===undefined && state.legacyStageMigrationRequired===undefined && state.capacityBeforeFetch!==true &&
    (state.recovery===undefined || state.recovery?.status==='completed' && instant(state.recovery.completedAt) && Date.parse(state.recovery.completedAt)>=Date.parse(state.completedAt));
}
function validCompletedStagePlan(config,target,current,signature,event) {
  if(!event || !completedPlanTarget(config,target) || current.record?.status!=='completed')return false;
  if(!event || typeof event!=='object' || Array.isArray(event) || Object.keys(event).sort().join(',')!==[...completedPlanKeys].sort().join(','))throw Error('Closed completed-plan evidence required');
  const attempt=paths(config,target,current.request),archiveFile=path.join(attempt.root,'completed-stage-plans',event.stateSha256+'.json');
  if(event.version!==1 || event.targetId!==target.id || event.requestId!==current.request.requestId || event.recordSha256!==digest(Buffer.from(JSON.stringify(current.record))) ||
      event.requestSha256!==digest(Buffer.from(current.record.request_bytes)) || event.fromSignature!==current.record.signature || event.toSignature!==signature ||
      event.fromSignature!==planSignature(config,{...target,stages:['default']}) || event.toSignature!==planSignature(config,target) ||
      !/^[a-f0-9]{64}$/.test(event.stateSha256||'') || event.stateFile!==current.stateFile || event.archiveFile!==archiveFile ||
      !closedCompletion(event.nativeClosure,target,event.sourceCommit,event.completedAt))throw Error('Original completed-plan binding changed');
  privateDirectory(path.dirname(archiveFile));
  const bytes=privateStateBytes(archiveFile),state=JSON.parse(bytes);
  if(digest(bytes)!==event.stateSha256 || !completedPlanState(state,current,config,target) || state.sha!==event.sourceCommit || state.completedAt!==event.completedAt)throw Error('Archived completed-plan state changed');
  return true;
}
/** An append-only authorization for one known plan extension. The original
 * intent, retained failure, completed state and journal row are never rewritten;
 * normal release admission must still build the newest source under the new plan. */
async function adoptCompletedStagePlan({config,target,journal,signatureFor,recoveryJournal,assertClosedTargetSource}) {
  if(!completedPlanTarget(config,target))return false;
  const current=context(config,target,journal),record=current.record;
  if(!record)return false;
  if(typeof signatureFor!=='function')throw Error('Canonical completed-plan signature required');
  const signature=signatureFor(target);
  if(signature!==planSignature(config,target))throw Error('Completed-plan signature definition changed');
  if(record.signature===signature)return false;
  if(validCompletedStagePlan(config,target,current,signature,journal.completedStagePlan(target.id)))return false;
  if(record.status!=='completed' || record.signature!==signatureFor({...target,stages:['default']}) || !recoveryJournal || typeof assertClosedTargetSource!=='function')throw Error('Only a naturally completed original production plan may be extended');
  assertActive(config,target,journal,record.signature);
  const bytes=privateStateBytes(current.stateFile),state=JSON.parse(bytes),stateSha256=digest(bytes);
  if(!completedPlanState(state,current,config,target))throw Error('Original idle default-stage completion required; preserve pending work');
  const localGit=args=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.commitGraph=false',...args],{cwd:current.target.directory,encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}}).trim();
  const source=()=>{
    ownedRepository(current.target.directory);
    if(localGit(['rev-parse','--show-toplevel'])!==current.target.directory || localGit(['rev-parse','HEAD'])!==state.sha || localGit(['status','--porcelain','--untracked-files=normal']))throw Error('Completed production source changed');
    if(!/^[a-f0-9]{40}$/.test(current.executionSource||''))throw Error('Original completed build execution source required');
    localGit(['merge-base','--is-ancestor',current.executionSource,state.sha]);
  };
  const assertFiles=()=>{
    if(digest(privateStateBytes(current.stateFile))!==stateSha256 || digest(originalBytes(config,target))!==record.original_digest || retainedFiles(target)!==record.retained_files ||
        recoveryJournal.unresolved(target.id) || recoveryJournal.deferred(target.id))throw Error('Completed production occurrence or recovery changed');
  };
  const nativeProof=async()=>{
    const proof=await assertClosedTargetSource(state.sha,target.id,state.completedAt);
    if(!closedCompletion(proof,target,state.sha,state.completedAt))throw Error('Exact naturally closed production target/source/completion required');
    return proof;
  };
  source();assertFiles();const proof=await nativeProof();
  storage.assertCapacity(storage.configuration(target.directory,config.stateDirectory));
  const archiveDirectory=path.join(paths(config,target,current.request).root,'completed-stage-plans');
  privateDirectory(path.dirname(archiveDirectory));
  try{fs.mkdirSync(archiveDirectory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}privateDirectory(archiveDirectory);
  const archiveFile=path.join(archiveDirectory,stateSha256+'.json');
  try{
    const fd=fs.openSync(archiveFile,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);
    try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }catch(error){if(error.code!=='EEXIST')throw error;}
  for(const directory of [archiveDirectory,path.dirname(archiveDirectory)]){const fd=fs.openSync(directory,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
  if(!privateStateBytes(archiveFile).equals(bytes))throw Error('Original completed-plan archive differs');
  source();assertFiles();if(JSON.stringify(await nativeProof())!==JSON.stringify(proof))throw Error('Completed-plan native closure changed');
  const event={version:1,targetId:target.id,requestId:current.request.requestId,recordSha256:digest(Buffer.from(JSON.stringify(record))),requestSha256:digest(Buffer.from(record.request_bytes)),
    fromSignature:record.signature,toSignature:signature,sourceCommit:state.sha,completedAt:state.completedAt,stateFile:current.stateFile,archiveFile,stateSha256,nativeClosure:proof};
  journal.adoptStagePlan(record,event,()=>{assertFiles();if(!privateStateBytes(archiveFile).equals(bytes))throw Error('Completed-plan archive changed');});
  if(!validCompletedStagePlan(config,target,context(config,target,journal),signature,journal.completedStagePlan(target.id)))throw Error('Completed-plan admission readback changed');
  return true;
}
function assertActive(config,target,journal,signature) {
  const current = context(config,target,journal), record=current.record;
  if (!continuesQueue(record)) return current;
  ownedRepository(target.directory);
  const original=originalBytes(config,target);
  if(digest(original)!==record.original_digest)throw Error('Retained occurrence or build configuration changed');
  // Admission loads the retained occurrence's committed pipeline plan before
  // signing its configuration. Reconstruct that same plan from current config;
  // raw defaults omit its command metadata and cannot validate the claim.
  const retainedTarget=require('./package-cd.cjs').targetForRecovery(config,target,JSON.parse(original));
  const omittedPlan=!target.pipelinePlan && (retainedTarget.buildScript??'build')===(target.buildScript??'build') && JSON.stringify(retainedTarget.stages)===JSON.stringify(target.stages);
  // Reconstruct omitted derived metadata only. A changed command/stage plan
  // still needs its current signature and explicit completed-plan admission.
  const retainedSignature=omittedPlan?planSignature(config,retainedTarget):signature;
  if (record.retained_files !== retainedFiles(target) || record.signature !== retainedSignature && !validCompletedStagePlan(config,target,current,signature,journal.completedStagePlan(target.id)) || !originalBytes(config,target).equals(original)) throw Error('Retained occurrence or build configuration changed');
  if (git(target.directory,['rev-parse','HEAD']) !== current.request.sourceCommit) throw Error('Retained source checkout changed');
  if (record.status === 'active' && git(current.target.directory,['rev-parse','HEAD']) !== current.executionSource) throw Error('Admitted build source changed');
  if(record.status === 'superseded') {
    const state=JSON.parse(privateStateBytes(current.stateFile));
    if(state.sha === current.executionSource && (state.phase !== 'idle' || typeof state.supersededRelease !== 'string'))throw Error('Closed superseded build state unavailable');
  }
  return current;
}
function supersedeBuild(config,target,journal,signature) {
  const current=assertActive(config,target,journal,signature);
  if(current.record?.status !== 'active')return;
  const state=JSON.parse(privateStateBytes(current.stateFile)), archiveName=state.supersededRelease;
  if(typeof archiveName !== 'string' || !new RegExp('^'+target.id+'-'+current.executionSource+'-[a-f0-9-]{36}\\.json$').test(archiveName))throw Error('Closed fresh-build supersession unavailable');
  const archive=JSON.parse(privateStateBytes(path.join(config.stateDirectory,'superseded',archiveName)));
  if(archive.sha !== current.executionSource || archive.phase !== 'superseded' || archive.commandClosed !== true ||
    !/^[a-f0-9]{40}$/.test(archive.supersededBy || '') || archive.supersededBy === archive.sha || !target.stages.includes(archive.pendingStage))throw Error('Original fresh-build supersession differs');
  const expected={...archive,phase:'idle',checkedAt:archive.supersededAt,supersededRelease:archiveName};
  for(const key of ['pendingStage','supersededBy','supersededAt','commandClosed','publishedCanaryClosure','observedSha','stage','error'])delete expected[key];
  // Recovery reporting may settle independently after a journal interruption;
  // it does not alter the closed release or grant another command admission.
  const actual={...state};delete actual.recovery;delete expected.recovery;
  if(JSON.stringify(actual) !== JSON.stringify(expected))throw Error('Closed fresh-build state changed before supersession');
  // The matching private archive proves this exact occurrence's child closed.
  // A crash before this transaction is reconciled from those same fixed bytes.
  journal.supersede(target.id,current.request.requestId);
}
module.exports={advanceReusableSource,originalQueueContext,supported,observeMaster,createBuildJournal,context,admitBuild,admitLatestCommandSuccessor,admitLatestPreparationSuccessor,snapshotPreparationSource,reconcileBuild,assertActive,continuesQueue,supersedeBuild,adoptCompletedStagePlan,retainedFiles};
