#!/usr/bin/env node
'use strict';
// Deliberately one incident, not an operator override for interrupted work.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {acquirePackageLane}=require('./package-cd-dispatcher.cjs');
const state='/Users/admin/.aglit-ai/package-cd/state';
const config='/Users/admin/.aglit-ai/package-cd/config.json';
const source='/Users/admin/Projects/aglit-cd/host-mac-runner-6124-20261020';
const id='bae0facc-bcea-47cb-9cd4-526b362111da';
const reservation=state+'/dispatch-reservations/dd2c2518-a64c-467b-8f7e-adc2bf1ced82';
const expected={id,owner:'public-api',observation_id:95,requested_source:'daf7f052928c9896128d17b15b1eefc65adbe63e',source_commit:null,status:'interrupted',
  created_at:'2026-10-20T20:14:29.661Z',finished_at:'2026-10-20T20:14:30.809Z',coordinator_pid:60627,coordinator_birth:'Tue Oct 20 13:11:56 2026',
  worker_pid:64447,worker_birth:'Tue Oct 20 13:14:29 2026',exit_code:1,exit_signal:null};
const expectedEvents=[{kind:'worker-scheduled',source_commit:expected.requested_source,at:expected.created_at},
  {kind:'worker-interrupted',source_commit:expected.requested_source,at:expected.finished_at}];
const sourcePins={
  'packages/pipeline-app/scripts/package-cd.cjs':'53e8f4cabe29f240995e4f7a9467137a23008ba649dd1df858976f2b3cb0f25b',
  'packages/pipeline-app/scripts/package-cd-dispatcher.cjs':'1e1c5623e4ae6c7a623dc5f60c47761cde393a55670d753690634fcc95d8772e',
  'packages/pipeline-app/scripts/package-cd-host-mac.cjs':'3edbdab49c9f3ece0eb96884c2b5315a7097bc21d0fa9479abb533ac9e074d36',
  'packages/pipeline-app/scripts/package-cd-dispatch-reservation.cjs':'ce39b0deade1a12fc0604c70f00d7c368db176a7f3a7055a8fc755dc491a40ec',
};
const hash=b=>createHash('sha256').update(b).digest('hex');
const fail=()=>{throw Error('Exact unadmitted Public API custody proof unavailable');};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const options={encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:5000,maxBuffer:2*1024*1024};
function directory(file,privateMode=true){
  const s=fs.lstatSync(file);
  if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&(privateMode?0o077:0o022))||fs.realpathSync(file)!==file)fail();
}
function stamp(s){return [s.dev,s.ino,s.mode,s.uid,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');}
function bytes(file,maximum=1048576,privateMode=true){
  const s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&(privateMode?0o077:0o022))||s.size<1||s.size>maximum||fs.realpathSync(file)!==file)fail();
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const b=fs.readFileSync(fd);if(b.length!==s.size||stamp(s)!==stamp(fs.fstatSync(fd))||stamp(s)!==stamp(fs.lstatSync(file)))fail();return b;}
  finally{fs.closeSync(fd);}
}
function ps(pid,field){return execFileSync('/bin/ps',['-p',String(pid),'-o',field+'='],options).trim();}
function nativeProof(){
  if(process.platform!=='darwin'||process.getuid()!==501||os.homedir()!=='/Users/admin')fail();
  if(ps(60627,'lstart')!==expected.coordinator_birth||ps(60627,'ppid')!=='60623'||ps(60627,'pgid')!=='60627'||
    hash(ps(60627,'command'))!=='76687f5a5283923226f42210f3f450db167a886351d74980a9ee2db4cba3ccd0')fail();
  const cwd=execFileSync('/usr/sbin/lsof',['-a','-p','60627','-d','cwd','-Fn'],options).trim().split('\n');
  if(cwd.filter(x=>x.startsWith('n')).join('\n')!=='n'+source)fail();
  const rows=execFileSync('/bin/ps',['-axo','pid=,ppid=,pgid='],options).trim().split('\n');
  for(const line of rows){const fields=line.trim().split(/\s+/);if(fields.length!==3||fields.some(x=>!/^\d+$/.test(x)))fail();
    if(fields.map(Number).includes(expected.worker_pid))fail();}
  const handles=spawnSync('/usr/sbin/lsof',['-a','-p',String(expected.worker_pid),'-Fpcfn'],options);
  if(handles.error||handles.signal||handles.status!==1||handles.stdout.trim()||handles.stderr.trim())fail();
  return {coordinatorPid:60627,coordinatorBirth:expected.coordinator_birth,workerPid:expected.worker_pid,workerBirth:expected.worker_birth,
    workerPidAbsent:true,workerChildrenAbsent:true,workerProcessGroupAbsent:true,workerOpenHandlesAbsent:true};
}
function fixedProof(){
  directory(state);directory(state+'/package-dispatch');directory(path.dirname(reservation));directory(reservation);directory(source,false);
  if(bytes(reservation+'/stop',32).toString()!=='stop\n')fail();
  const configBytes=bytes(config),reservationBytes=bytes(reservation+'/reservation.json',16384);
  if(hash(configBytes)!=='6d34dd4a1f4967790711637a01b8c63296fd872a0bff27ec6241ef0fd97ed464'||
    hash(reservationBytes)!=='b26f9c8162feac329aa5407b5c05400e36c1511733d4564b4c2688b58554ff65')fail();
  const request=JSON.parse(reservationBytes);
  if(request.configPath!==config||request.configSha256!==hash(configBytes)||request.launcherPid!==60613||
    request.argumentsSha256!==hash(JSON.stringify(['--config',config])))fail();
  // Do not invoke configAt(): this incident predates newer Host selectors.
  const setting=JSON.parse(configBytes);
  if(setting.stateDirectory!==state||setting.targets.filter(t=>t.id==='public-api').length!==1)fail();
  const target=setting.targets.find(t=>t.id==='public-api');
  if(target.directory!=='/Users/admin/Projects/aglit-cd/public-api'||target.package!=='packages/public-api'||!same(target.stages,['default'])||target.platform!=='darwin')fail();
  const sha=execFileSync('git',['-C',source,'rev-parse','HEAD'],options).trim();
  if(sha!=='6124fc9103d8da6d2d6feb628dc2f1295a3e4447')fail();
  for(const [relative,pin] of Object.entries(sourcePins)){
    const file=path.join(source,relative);
    if(hash(bytes(file,1048576,false))!==pin||fs.statSync(file).mtimeMs>Date.parse(expected.created_at)||fs.statSync(file).ctimeMs>Date.parse(expected.created_at))fail();
  }
  return {sourceCommit:sha,sourcePins,configSha256:hash(configBytes),reservationSha256:hash(reservationBytes),argumentsSha256:request.argumentsSha256};
}
function readAttempt(db){return db.prepare('SELECT * FROM attempts WHERE id=?').get(id);}
function events(db){return db.prepare('SELECT kind,source_commit,at FROM events WHERE owner=? AND attempt_id=? ORDER BY id').all('public-api',id);}
function checkOriginal(db){
  const row=readAttempt(db);
  if(!row||Object.keys(expected).some(k=>row[k]!==expected[k])||!same(events(db),expectedEvents))fail();
  const owner=db.prepare('SELECT * FROM owners WHERE owner=?').get('public-api');
  if(owner?.active_id!==id)fail();
  return {attempt:{...row},owner:{...owner},events:events(db)};
}
function syncDirectory(file){const fd=fs.openSync(file,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function archive(proof){
  const parent=state+'/package-dispatch/reconciliations',file=parent+'/'+id+'-unadmitted-v1.json';
  try{fs.mkdirSync(parent,{mode:0o700});syncDirectory(path.dirname(parent));}catch(e){if(e.code!=='EEXIST')throw e;}
  directory(parent);
  let content;
  try{
    content=bytes(file,131072);
    const saved=JSON.parse(content);
    if(saved.kind!=='aglit-package-cd-unadmitted-reconciliation-v1'||!same(saved.proof,proof)||
      Object.keys(saved).sort().join(',')!=='kind,proof,recordedAt'||!Number.isFinite(Date.parse(saved.recordedAt))||
      new Date(saved.recordedAt).toISOString()!==saved.recordedAt||Date.parse(saved.recordedAt)<Date.parse(expected.finished_at)||Date.parse(saved.recordedAt)>Date.now())fail();
  }catch(e){
    if(e.code!=='ENOENT')throw e;
    content=Buffer.from(JSON.stringify({kind:'aglit-package-cd-unadmitted-reconciliation-v1',recordedAt:new Date().toISOString(),proof})+'\n');
    const fd=fs.openSync(file,'wx',0o600);
    try{fs.writeFileSync(fd,content);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    syncDirectory(parent);
  }
  if(!bytes(file,131072).equals(content))fail();
  return {file,sha256:hash(content),record:JSON.parse(content)};
}
function reconcileLegacyUnadmittedPublicApi(){
  const fixed=fixedProof(),native=nativeProof();
  // The original SQLite package lane must actually be acquired, not inferred
  // from a missing PID or lsof result. No package/recovery command is invoked.
  const originalLane=state+'/package-dispatch/public-api-lease.sqlite',s=fs.lstatSync(originalLane);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==501||(s.mode&0o077)||fs.realpathSync(originalLane)!==originalLane)fail();
  const lane=acquirePackageLane(state,'public-api');
  if(lane.busy)fail();
  let db;
  try{
    const journal=state+'/package-dispatch/journal.sqlite';bytes(journal,32*1024*1024);
    db=new DatabaseSync(journal);db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    try{
      const original=checkOriginal(db);
      if(!same(fixedProof(),fixed)||!same(nativeProof(),native))fail();
      const receipt=archive({original,fixed,native,reason:'busy-lane-finally-close-typeerror-before-worker-admission',publicationOutcome:'unresolved'});
      if(!same(checkOriginal(db),original)||!same(fixedProof(),fixed)||!same(nativeProof(),native))fail();
      const candidates=[original.owner.pending_id,original.owner.observed_id,original.attempt.observation_id].filter(x=>x!==null)
        .map(key=>db.prepare('SELECT * FROM observations WHERE id=? AND owner=?').get(key,'public-api'));
      if(candidates.some(x=>!x||!/^[a-f0-9]{40}$/.test(x.source_commit)||!Number.isFinite(Date.parse(x.observed_at))))fail();
      candidates.sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at)||b.id-a.id);
      const changed=db.prepare("UPDATE attempts SET status='closed' WHERE id=? AND status='interrupted' AND source_commit IS NULL AND exit_code=1 AND exit_signal IS NULL").run(id);
      if(changed.changes!==1)fail();
      const cleared=db.prepare('UPDATE owners SET active_id=NULL,pending_id=? WHERE owner=? AND active_id=?').run(candidates[0]?.id??null,'public-api',id);
      if(cleared.changes!==1)fail();
      const insert=db.prepare('INSERT INTO events(owner,attempt_id,kind,source_commit,at) VALUES (?,?,?,?,?)');
      insert.run('public-api',id,'worker-unadmitted-reconciled:'+receipt.sha256,null,receipt.record.recordedAt);
      insert.run('public-api',id,'workflow-metadata-only',null,expected.finished_at);
      // Preserve exit1, original times and every target/build/recovery row.
      db.exec('COMMIT');
      return {kind:'aglit-package-cd-unadmitted-reconciled-v1',attemptId:id,custody:'closed',exitCode:1,publicationOutcome:'unresolved',archiveSha256:receipt.sha256};
    }catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}
  }finally{db?.close();lane.close();}
}
if(require.main===module){
  if(process.argv.length!==3||process.argv[2]!=='--apply'){console.error('Usage: package-cd-unadmitted-reconcile.cjs --apply (one fixed incident only)');process.exitCode=1;}
  else try{console.log(JSON.stringify(reconcileLegacyUnadmittedPublicApi()));}catch{console.error('Exact unadmitted Public API custody reconciliation unconfirmed; inspect the original archive/journal before retry');process.exitCode=1;}
}
module.exports={reconcileLegacyUnadmittedPublicApi};
