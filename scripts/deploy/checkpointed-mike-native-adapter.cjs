#!/usr/bin/env node
'use strict';
// Guest-local operator CLI. Never exports SDK tokens, private keys or plist contents.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const coordinator=require('./checkpointed-mike-maintenance.cjs');
const DEVICE='17c125cde5b5f413', SOURCE='a783deb6bf1a0424ec7cbfa6ba98f931107c6254';
const ACTIVE='deploy-20261014-193849-tahoe-base', ROLLBACK='deploy-20261014-115818-tahoe-base';
const LABEL='ai.aglit.desktop.managed', WATCHDOG=LABEL+'-supervisor-watchdog';
const CANONICAL='/Applications/Aglit AI.app';
const DB='/Users/admin/Library/Application Support/Aglit AI/storage-v2.sqlite';
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const stable=x=>JSON.stringify(x);
function run(exe,args,timeout=5000){return execFileSync(exe,args,{encoding:'utf8',timeout,maxBuffer:4*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,LC_ALL:'C'}});}
function privateRead(file,max=4*1024*1024){
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==501||(s.mode&0o077)||s.size>max)throw Error('Protected operator file required');return fs.readFileSync(fd);}finally{fs.closeSync(fd);}
}
function write(file,value){const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,value);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function plist(label){
  const file='/Users/admin/Library/LaunchAgents/'+label+'.plist';
  const bytes=fs.readFileSync(file),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.uid!==501||(s.mode&0o022))throw Error('Untrusted managed plist');
  const parsed=JSON.parse(run('/usr/bin/plutil',['-convert','json','-o','-',file]));
  if(parsed.Label!==label||!Array.isArray(parsed.ProgramArguments)||!parsed.ProgramArguments.length)throw Error('Managed plist identity mismatch');
  return {file,bytes,parsed};
}
function service(label){
  const p=plist(label);let text,registered=true;
  try{text=run('/bin/launchctl',['print','gui/501/'+label]);}catch(error){
    const detail=String(error.stderr||'');
    if(!/Could not find service|Could not find specified service/.test(detail))throw Error('Service inspection unavailable');
    text='';registered=false;
  }
  const disabled=run('/bin/launchctl',['print-disabled','gui/501']);
  const escaped=label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const match=new RegExp('"'+escaped+'"\\s*=>\\s*(true|false)').exec(disabled);
  const pid=/^\s*pid = (\d+)\s*$/m.exec(text);
  const expectedHash=label===LABEL?'2999922d3a6f1408ea20c200ccb7341639d4458c78fc1bf0b63bc593aad71724':'77bc71a0ab50979f5c512337c97e182f70b076b939a39882af35aded6e530f9a';
  if(hash(p.bytes)!==expectedHash)throw Error('Known service plist bytes changed');
  return {label,plistPath:p.file,plistSha256:hash(p.bytes),registered,disabled:match?.[1]==='true',pid:pid?Number(pid[1]):null};
}
function inventory(){
  return run('/bin/ps',['-ww','-axo','pid=,ppid=,lstart=,comm=']).split('\n').filter(Boolean).map(line=>{
    const m=/^\s*(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})\s+(.+)$/.exec(line);
    if(!m)throw Error('Process inventory incomplete');
    return {pid:Number(m[1]),ppid:Number(m[2]),startedAt:m[3].replace(/\s+/g,' '),executable:m[4]};
  });
}
function descendants(rows,pid){const ids=new Set([pid]);let changed=true;while(changed){changed=false;for(const r of rows)if(ids.has(r.ppid)&&!ids.has(r.pid)){ids.add(r.pid);changed=true;}}return rows.filter(r=>ids.has(r.pid)&&r.pid!==pid);}
function identity(p){return p&&{pid:p.pid,startedAt:p.startedAt,executable:p.executable};}
function signedCanonical(){
  const p=plist(LABEL),exe=path.join(CANONICAL,'Contents/MacOS/Aglit AI');
  if(p.parsed.ProgramArguments[0]!==exe||!p.parsed.ProgramArguments.includes('--aglit-runtime-supervisor')||fs.realpathSync(CANONICAL)!==CANONICAL)throw Error('Registered canonical restart target changed');
  run('/usr/bin/codesign',['--verify','--deep','--strict','--test-requirement','=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',CANONICAL],30000);
  let detail;try{const r=require('node:child_process').spawnSync('/usr/bin/codesign',['-d','--verbose=4',CANONICAL],{encoding:'utf8',timeout:5000,maxBuffer:65536});if(r.error||r.status!==0)throw Error();detail=r.stderr;}catch{throw Error('Canonical signature identity unavailable');}
  const cd=/^CDHash=([a-f0-9]{40,64})$/m.exec(detail)?.[1];
  const roots=['Contents/Resources/app.asar.unpacked','Contents/Resources/app'].flatMap(x=>[path.join(CANONICAL,x),path.join(CANONICAL,x,'dist-electron/desktop-app')]).filter(x=>fs.existsSync(path.join(x,'build-info.json'))&&fs.existsSync(path.join(x,'electron/runtime-generation-supervisor.js')));
  if(roots.length!==1||!cd)throw Error('Canonical runtime identity ambiguous');
  const info=JSON.parse(fs.readFileSync(path.join(roots[0],'build-info.json')));
  if(info.gitCommit!==SOURCE||info.fingerprint!=='8534f80e073ed93c2a9eb4d22d75729a66b31a205d5bf4a35093e645c1ae412f')throw Error('Canonical signed recovery bytes changed');
  return {appPath:CANONICAL,source:SOURCE,codeDirectoryHash:cd,signatureVerified:true,canonicalPlistVerified:true};
}
function tasks(runIds){
  if(fs.realpathSync(DB)!==DB)throw Error('Known task database path changed');
  if(runIds&&(!Array.isArray(runIds)||runIds.length>128||runIds.some(x=>typeof x!=='string'||!/^[A-Za-z0-9._:-]{1,180}$/.test(x))))throw Error('Invalid exact continuation IDs');
  const selection=runIds?"id IN ("+runIds.map(x=>"'"+x+"'").join(',')+")":"state IN ('waiting','starting','running','paused')";
  const uri=pathToFileURL(DB);uri.searchParams.set('mode','ro');
  const rows=JSON.parse(run('/usr/bin/sqlite3',['-readonly','-json',uri.href,
    `PRAGMA query_only=ON; BEGIN; SELECT json_object('runs',(SELECT json_group_array(json_object('id',id,'task_id',task_id,'session_id',session_id,'state',state,'owner_id',owner_id,'lease_expires_at',lease_expires_at,'provider_pid',provider_pid,'updated_at',updated_at)) FROM (SELECT id,task_id,session_id,state,owner_id,lease_expires_at,provider_pid,updated_at FROM task_runtime_runs WHERE ${selection} ORDER BY updated_at DESC LIMIT 129)), 'leases',(SELECT json_group_array(json_object('resource_key',resource_key,'owner_id',owner_id,'run_id',run_id,'expires_at',expires_at,'updated_at',updated_at)) FROM (SELECT resource_key,owner_id,run_id,expires_at,updated_at FROM task_runtime_leases LIMIT 129))) AS checkpoint; COMMIT;`]));
  const data=JSON.parse(rows[0]?.checkpoint||'null');
  if(!data||!Array.isArray(data.runs)||!Array.isArray(data.leases)||data.runs.length>=129||data.leases.length>=129)throw Error('Task checkpoint coverage incomplete');
  return {observedAt:new Date().toISOString(),...data,runCoverageComplete:true,leaseCoverageComplete:true};
}
function createAdapter(options){
  if(process.platform!=='darwin'||process.getuid()!==501||os.homedir()!=='/Users/admin'||!options||Object.keys(options).some(k=>!['identityFingerprint','directory','casPath','casSha256'].includes(k))||!/^[a-f0-9]{64}$/.test(options.identityFingerprint))throw Error('Original admitted guest/operator inputs required');
  if(!/^[a-f0-9]{64}$/.test(options.casSha256))throw Error('Exact prior process checkpoint digest required');
  const casBytes=privateRead(options.casPath);if(hash(casBytes)!==options.casSha256)throw Error('Prior process checkpoint changed');
  const cas=JSON.parse(casBytes);
  if(cas.deviceId!==DEVICE||cas.activeGenerationId!==ACTIVE||cas.rollbackGenerationId!==ROLLBACK||!Array.isArray(cas.scope)||cas.scope.length>256)throw Error('Original checkpoint target mismatch');
  let lastObservation;
  const admit=()=>{
    const userData=path.join(os.homedir(),'Library/Application Support/Aglit AI');
    const der=crypto.createPublicKey(fs.readFileSync(path.join(userData,'app-rsa-key.pem'))).export({type:'spki',format:'der'});
    if(hash(der)!==options.identityFingerprint)throw Error('Seeded device identity changed');
    const sdk=JSON.parse(fs.readFileSync(path.join(userData,'ipc/sdk-ipc.json'))),url=new URL(sdk.httpBaseUrl);
    if(url.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||!sdk.token)throw Error('Authenticated local SDK unavailable');
    return {sdk,url};
  };
  const call=async action=>{const {sdk,url}=admit();const r=await fetch(new URL('/__aglit/deploy/'+action,url),{headers:{'x-aglit-sdk-authorization':sdk.token,Connection:'close'},signal:AbortSignal.timeout(7000)});if(!r.ok)throw Error('Authenticated supervisor observation refused');return r.json();};
  const verifyLease=async()=>{
    admit();const file=path.join(os.homedir(),'.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json');
    const lease=JSON.parse(fs.readFileSync(file)),expected=Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
    if(!Number.isSafeInteger(expected)||expected<=1||lease.pid!==expected)throw Error('Existing heavy deploy lease required');
    const rows=inventory(),byPid=new Map(rows.map(r=>[r.pid,r]));let pid=process.pid;const seen=new Set();
    while(pid!==expected){if(pid<=1||seen.has(pid)||!byPid.has(pid))throw Error('Maintenance is outside the lease ancestry');seen.add(pid);pid=byPid.get(pid).ppid;}
  };
  const adapter={
    verifyLease,
    observe:async()=>{
      const [status,control]=await Promise.all([call('status'),call('inventory')]);const state=status.supervisor;
      if(control.deviceId!==DEVICE||status.success!==true||!state||state.activeGenerationId!==ACTIVE||state.rollbackGenerationId!==ROLLBACK||state.process?.pid!==control.supervisorPid||control.activeGenerationId!==ACTIVE||control.untrackedRuntimeCount!==0||!['idle','active'].includes(control.operationState))throw Error('Original controller state changed');
      const active=state.generations?.[ACTIVE],rollback=state.generations?.[ROLLBACK];
      // Inventory deliberately reports a retained draining generation as active.
      // This approved whole-app maintenance interrupts that exact pair; it does
      // not claim the drain is idle or permit another starting/unknown runtime.
      // Apply still requires the exclusive deploy lease and the full process CAS.
      if(!active?.pid||!rollback?.pid||active.status!=='ready'||rollback.status!=='draining'||
        Object.keys(state.generations).length!==2||!Array.isArray(control.generations)||control.generations.length!==2||
        control.generations.some(g=>g.id===ACTIVE?g.status!=='ready':g.id===ROLLBACK?g.status!=='draining':true))throw Error('Original generation pair unavailable');
      const rows=inventory(),roots=[state.process.pid,active.pid,rollback.pid],scope=new Map();
      for(const pid of roots){const root=rows.find(r=>r.pid===pid);if(!root)throw Error('Runtime root exited');scope.set(pid,root);for(const row of descendants(rows,pid))scope.set(row.pid,row);}
      const expected=cas.scope.map(({pid,ppid,startedAt,executable})=>({pid,ppid,startedAt:startedAt.replace(/\s+/g,' '),executable})).sort((a,b)=>a.pid-b.pid);
      if(stable([...scope.values()].sort((a,b)=>a.pid-b.pid))!==stable(expected)||state.process.pid!==cas.controller.pid)throw Error('Known process ancestry checkpoint drifted; preserve original owners');
      const find=id=>control.generations.find(g=>g.id===id)?.gitCommit;
      lastObservation={deviceId:DEVICE,uid:501,publicKeyFingerprint:options.identityFingerprint,checkedAt:Date.now(),service:service(LABEL),watchdog:service(WATCHDOG),runtime:{controllerPid:state.process.pid,activePid:active.pid,rollbackPid:rollback.pid,activeGenerationId:ACTIVE,rollbackGenerationId:ROLLBACK,activeSource:find(ACTIVE),rollbackSource:find(ROLLBACK)},processes:[...scope.values()].sort((a,b)=>a.pid-b.pid),restore:signedCanonical()};
      lastObservation.checkedAt=Date.now();return lastObservation;
    },
    checkpointTasks:async()=>{
      admit();const data=tasks();write(path.join(options.directory,'task-runtime-metadata.json'),JSON.stringify(data)+'\n');
      return data.runs.map(r=>({taskId:r.task_id,runId:r.id,sessionId:r.session_id,state:r.state,ownerPid:r.owner_id&&/:(\d+)$/.test(r.owner_id)?Number(/:(\d+)$/.exec(r.owner_id)[1]):null,leaseExpiresAt:r.lease_expires_at}));
    },
    checkpointService:async(s,d)=>{const current=service(s.label);if(stable(current)!==stable(s))throw Error('Service changed during checkpoint');const file=path.join(d,s.label+'.plist');write(file,plist(s.label).bytes);return {path:file,sha256:hash(fs.readFileSync(file))};},
    suspendService:async expected=>{
      await verifyLease();if(stable(service(expected.label))!==stable(expected))throw Error('Service owner CAS failed');
      if(expected.label===LABEL){
        if(!lastObservation)throw Error('Full runtime checkpoint unavailable');
        const rows=inventory(),scope=new Map();for(const pid of [lastObservation.runtime.controllerPid,lastObservation.runtime.activePid,lastObservation.runtime.rollbackPid]){const root=rows.find(r=>r.pid===pid);if(root)scope.set(pid,root);for(const row of descendants(rows,pid))scope.set(row.pid,row);}
        if(stable([...scope.values()].sort((a,b)=>a.pid-b.pid))!==stable(lastObservation.processes))throw Error('New owned process detected; recheckpoint before interruption');
      }
      if(expected.registered)run('/bin/launchctl',['bootout','gui/501/'+expected.label],15000);
      const deadline=Date.now()+15000;
      while(service(expected.label).registered){
        if(Date.now()>=deadline)throw Error('Exact service registration did not stop');
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    },
    readProcess:async pid=>inventory().find(r=>r.pid===pid)||null,
    readDescendants:async pid=>descendants(inventory(),pid),
    signalExactProcess:async(expected,signal)=>{await verifyLease();if(signal!=='SIGTERM'||!Number.isSafeInteger(expected.pid)||expected.pid<=1)throw Error('Exact graceful signal required');const current=inventory().find(r=>r.pid===expected.pid);if(!current||stable(identity(current))!==stable(expected))throw Error('Exact PID custody changed');process.kill(expected.pid,'SIGTERM');},
    restoreService:async(expected,backup,restore)=>{
      await verifyLease();const current=service(expected.label);
      if(current.registered||current.disabled!==expected.disabled||current.plistSha256!==expected.plistSha256||hash(privateRead(backup.path,1024*1024))!==expected.plistSha256)throw Error('Service restore CAS failed');
      if(expected.label===LABEL&&stable(signedCanonical())!==stable(restore))throw Error('Known signed restart bytes changed');
      run('/bin/launchctl',['bootstrap','gui/501',expected.plistPath],15000);
      // Never enable/disable: preserve the pre-existing explicit state or absence.
      const restored=service(expected.label);if(!restored.registered||restored.disabled!==expected.disabled||restored.plistSha256!==expected.plistSha256)throw Error('Original registration restoration unverified');
    },
    verifyRecovery:async expected=>{
      const deadline=Date.now()+90000;
      while(Date.now()<deadline){
        await verifyLease();let status,control;
        try{[status,control]=await Promise.all([call('status'),call('inventory')]);}catch{await new Promise(r=>setTimeout(r,500));continue;}
        const state=status.supervisor,g=state?.generations?.[state?.activeGenerationId],record=control.generations?.find(r=>r.id===state?.activeGenerationId),health=g?.lastHealth;
        if(control.deviceId===DEVICE&&control.supervisorPid===state?.process?.pid&&control.activeGenerationId===state?.activeGenerationId&&record?.gitCommit===SOURCE&&health?.mainOk===true&&health?.remoteOk===true&&health?.ok===true&&Date.now()-health.checkedAt<15000&&control.untrackedRuntimeCount===0){
          const rows=inventory();for(const old of expected.original.processes)if(rows.some(r=>stable(identity(r))===stable(identity(old))))throw Error('Original process scope remains alive');
          const current=tasks(expected.taskReferences.map(r=>r.runId)),byId=new Map(current.runs.map(r=>[r.id,r]));
          for(const ref of expected.taskReferences){const row=byId.get(ref.runId);if(!row||row.task_id!==ref.taskId||row.session_id!==ref.sessionId||(['paused','waiting'].includes(ref.state)&&row.state!==ref.state))throw Error('Original task/hold continuation changed; operator inspection required');}
          return {verified:true};
        }
        await new Promise(r=>setTimeout(r,500));
      }
      throw Error('Signed original-device recovery did not verify within90seconds');
    }
  };
  return adapter;
}
module.exports={createAdapter};
if(require.main===module){
  (async()=>{
    const args=process.argv.slice(2),mode=args.shift();if(!['prepare','apply'].includes(mode)||args.length%2)throw Error('Use prepare/apply with named protected operator inputs');
    const opts={};for(let i=0;i<args.length;i+=2){if(!['--fingerprint','--directory','--cas-file','--cas-sha256','--receipt','--sha256','--checkpoint-id'].includes(args[i])||Object.hasOwn(opts,args[i]))throw Error('Unknown or duplicate operator input');opts[args[i]]=args[i+1];}
    const directory=fs.realpathSync(opts['--directory']),adapter=createAdapter({identityFingerprint:opts['--fingerprint'],directory,casPath:opts['--cas-file'],casSha256:opts['--cas-sha256']});
    if(mode==='prepare'&&Object.keys(opts).some(k=>!['--fingerprint','--directory','--cas-file','--cas-sha256'].includes(k)))throw Error('Prepare is read-only apart from private checkpoints');
    const result=mode==='prepare'?await coordinator.prepare({adapter,directory}):await coordinator.apply({adapter,file:opts['--receipt'],sha256:opts['--sha256'],checkpointId:opts['--checkpoint-id']});
    console.log(JSON.stringify(result));
  })().catch(error=>{console.error(JSON.stringify({success:false,error:'Guarded maintenance refused or incomplete',...(error.journal?{journal:error.journal,requiresOperatorRecovery:true}:{})}));process.exitCode=1;});
}
