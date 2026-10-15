'use strict';
// Executed on the registered guest over existing SSH. Credentials never leave it.
async function control(input) {
  if(!input||typeof input!=='object'||Array.isArray(input)||!['runtime-update','inventory','metrics','sanity','rollback','permission-reset','verify-legacy-controller','maintenance','maintenance-status'].includes(input.action)||!/^([a-f0-9]{16})$/.test(input.deviceId)||!/^([a-f0-9]{64})$/.test(input.fingerprint))throw Error('Invalid guest control input');
  const keys=['action','deviceId','fingerprint',...(input.action==='runtime-update'?['runtimeRelease','generationId','managedData']:input.action==='rollback'?['generationId','expectedActiveGenerationId','force']:input.action==='permission-reset'?['expectedActiveGenerationId']:input.action==='maintenance'?['jobId','buildsOnly','maintenanceBundle']:input.action==='maintenance-status'?['jobId']:[])];
  if(Object.keys(input).some(key=>!keys.includes(key)))throw Error('Unknown guest control input');
  if(input.action==='runtime-update') {
    const value=input.runtimeRelease;
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='arch,baselineFingerprint,commit,platform,ref,sha256,source,url,version'||
      value.version!==1||!/^([a-f0-9]{40})$/.test(value.commit)||!/^runtime-candidates\/[a-f0-9]{64}$/.test(value.ref)||!/^([a-f0-9]{40})$/.test(value.source)||!/^([a-f0-9]{64})$/.test(value.sha256)||!/^([a-f0-9]{64})$/.test(value.baselineFingerprint)||
      value.platform!==process.platform||value.arch!==process.arch||typeof input.generationId!=='string'||!/^runtime-[A-Za-z0-9._-]{1,128}$/.test(input.generationId))throw Error('Invalid runtime update input');
    const url=new URL(value.url);
    if(url.protocol!=='https:'||url.hostname!=='github.com'||url.port||url.username||url.password||url.search||url.hash||!/^\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.git$/.test(url.pathname))throw Error('Invalid runtime artifact URL');
  }
  if(input.buildsOnly!==undefined&&typeof input.buildsOnly!=='boolean')throw Error('Invalid build cleanup scope');
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
  let cleanupFiles;
  if(input.action==='maintenance'){
    const bundle=input.maintenanceBundle;
    const names=['SKILL.md','prune-dev-generations.js','inspect-dev-generation-windows.ps1'];
    if(!bundle||typeof bundle!=='object'||Array.isArray(bundle)||Object.keys(bundle).some(k=>!['revision','files'].includes(k))||!/^[a-f0-9]{40}$/.test(bundle.revision)||!Array.isArray(bundle.files)||bundle.files.length!==names.length)throw Error('Invalid cleanup tools bundle');
    cleanupFiles=bundle.files.map(file=>{
      if(!file||typeof file!=='object'||Object.keys(file).some(k=>!['name','sha256','base64'].includes(k))||!names.includes(file.name)||!/^[a-f0-9]{64}$/.test(file.sha256)||typeof file.base64!=='string'||file.base64.length>1000000||!/^[A-Za-z0-9+/]*={0,2}$/.test(file.base64))throw Error('Invalid cleanup tools file');
      const bytes=Buffer.from(file.base64,'base64');
      if(bytes.toString('base64')!==file.base64||crypto.createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw Error('Cleanup tools hash mismatch');
      return {...file,bytes};
    });
    if(new Set(cleanupFiles.map(f=>f.name)).size!==names.length)throw Error('Duplicate cleanup tools file');
  }
  const userData=process.platform==='win32'?path.join(process.env.APPDATA,'Aglit AI'):path.join(os.homedir(),'Library','Application Support','Aglit AI');
  const der=crypto.createPublicKey(fs.readFileSync(path.join(userData,'app-rsa-key.pem'))).export({type:'spki',format:'der'});
  if(crypto.createHash('sha256').update(der).digest('hex')!==input.fingerprint)throw Error('Device identity mismatch');
  async function computerMetrics(){
  // Aggregate guest telemetry only; no endpoint addresses or process arguments leave it.
  const metrics={sampledAt:Date.now(),scope:'guest',platform:process.platform,cpuCount:os.cpus().length,cpuPercent:null,
    memoryTotalBytes:os.totalmem(),memoryFreeBytes:os.freemem(),load1:process.platform==='win32'?null:os.loadavg()[0],
    diskTotalBytes:null,diskFreeBytes:null,socketCount:null};
  try{
    const sample=()=>os.cpus().reduce((all,cpu)=>{for(const [key,value]of Object.entries(cpu.times)){all.total+=value;if(key==='idle')all.idle+=value;}return all;},{total:0,idle:0});
    const start=sample();await new Promise(resolve=>setTimeout(resolve,150));const end=sample();
    if(end.total>start.total)metrics.cpuPercent=Math.max(0,Math.min(100,100*(1-(end.idle-start.idle)/(end.total-start.total))));
  }catch{}
  try{const disk=fs.statfsSync(userData);metrics.diskTotalBytes=disk.blocks*disk.bsize;metrics.diskFreeBytes=disk.bavail*disk.bsize;}catch{}
  try{
    const {execFileSync}=require('node:child_process');
    const output=process.platform==='win32'
      ?execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-NetTCPConnection -ErrorAction Stop | Measure-Object).Count'],{encoding:'utf8',timeout:5000,maxBuffer:256000})
      :execFileSync('/usr/sbin/netstat',['-an'],{encoding:'utf8',timeout:5000,maxBuffer:256000});
    const count=process.platform==='win32'?Number(output.trim()):output.split('\n').filter(line=>/^tcp[46]?\s/.test(line)).length;
    if(Number.isSafeInteger(count)&&count>=0)metrics.socketCount=count;
  }catch{}
  return metrics;
  }
  async function deviceHealth(){
    const health={checkedAt:Date.now(),supervisorReachable:false,guardedRollback:false,supervisorPid:null,activeGenerationId:null,generationId:null,healthCheckedAt:null,mainHealthy:null,remoteHealthy:null,publicAliasCheckedAt:null,publicAliasHealthy:null,publicAliasGenerationId:null,state:'unknown',reason:'probe-unavailable'};
    try{
      const credential=JSON.parse(fs.readFileSync(path.join(userData,'ipc','sdk-ipc.json'),'utf8'));
      const endpoint=new URL(credential.httpBaseUrl);
      if(!credential.token||endpoint.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname)||endpoint.username||endpoint.password)return health;
      const response=await fetch(new URL('/__aglit/deploy/status',endpoint),{headers:{'x-aglit-sdk-authorization':credential.token,'Connection':'close'},signal:AbortSignal.timeout(5000)});
      const value=await response.json(),state=value.supervisor;
      if(!response.ok||value.success!==true||!state||!Number.isSafeInteger(state.process?.pid)||state.process.pid<=0||!Object.hasOwn(state,'activeGenerationId')||state.activeGenerationId!==null&&!/^[A-Za-z0-9._-]{1,128}$/.test(state.activeGenerationId)||!state.generations||typeof state.generations!=='object'||Array.isArray(state.generations))return health;
      health.supervisorReachable=true;health.guardedRollback=state.capabilities?.pipelineRollbackVersion===1;health.supervisorPid=state.process.pid;health.activeGenerationId=state.activeGenerationId;
      const generations=Object.values(state.generations).filter(g=>g&&typeof g==='object'&&/^[A-Za-z0-9._-]{1,128}$/.test(g.id));
      const generation=state.activeGenerationId?generations.find(g=>g.id===state.activeGenerationId):generations.filter(g=>g.status==='starting').sort((a,b)=>(b.startedAt||0)-(a.startedAt||0))[0];
      health.generationId=generation?.id||null;
      const sample=generation?.lastHealth;
      if(Number.isSafeInteger(sample?.checkedAt)&&sample.checkedAt>=0&&sample.checkedAt<=health.checkedAt+120000){health.healthCheckedAt=sample.checkedAt;health.mainHealthy=typeof sample.mainOk==='boolean'?sample.mainOk:null;health.remoteHealthy=typeof sample.remoteOk==='boolean'?sample.remoteOk:null;}
      if(health.healthCheckedAt!==null&&health.checkedAt-health.healthCheckedAt<=120000){
        if(health.mainHealthy===false){health.state='unhealthy';health.reason='main-unhealthy';}
        else if(health.remoteHealthy===false){health.state='unhealthy';health.reason='remote-unhealthy';}
        else if(health.activeGenerationId&&health.mainHealthy===true&&health.remoteHealthy===true&&sample.ok===true){health.state='healthy';health.reason='none';}
        else{health.state=health.activeGenerationId?'unknown':'starting';health.reason=health.activeGenerationId?'health-stale':'no-serving-generation';}
      }else{health.state=health.activeGenerationId?'unknown':'starting';health.reason=health.activeGenerationId?'health-stale':'no-serving-generation';}
    }catch{}
    const internalFresh=health.healthCheckedAt!==null&&health.checkedAt-health.healthCheckedAt<=120000;
    if(health.mainHealthy===false){health.state='unhealthy';health.reason='main-unhealthy';}
    else if(health.remoteHealthy===false){health.state='unhealthy';health.reason='remote-unhealthy';}
    else if(health.supervisorReachable&&health.activeGenerationId&&health.generationId===health.activeGenerationId&&internalFresh&&health.mainHealthy===true&&health.remoteHealthy===true){health.state='unknown';health.reason='public-alias-probe-failed';}
    else{health.state=health.activeGenerationId?'unknown':'starting';health.reason=health.activeGenerationId?'health-stale':'no-serving-generation';}
    return health;
  }
  if(input.action==='metrics')return {deviceId:input.deviceId,computerMetrics:await computerMetrics(),health:await deviceHealth()};
  const sdk=JSON.parse(fs.readFileSync(path.join(userData,'ipc','sdk-ipc.json'),'utf8'));
  if(!sdk.token)throw Error('Guest SDK credential unavailable');
  const origin=new URL(sdk.httpBaseUrl||'http://127.0.0.1:49118');
  if(!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||origin.protocol!=='http:')throw Error('SDK control must remain loopback');
  const call=async(action,body)=>{
    const response=await fetch(new URL('/__aglit/deploy/'+action,origin),{method:body?'POST':'GET',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json','Connection':'close'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(input.action==='runtime-update'?1200000:body?180000:15000)});
    if(!response.ok)throw Error('Supervisor '+action+' failed: '+response.status);return response.json();
  };
  if(input.action==='runtime-update') {
    // The authenticated Pipeline runner supplies private setup metadata separately
    // from the GitHub code tree. Bind it to this original guest's installed key.
    const data=input.managedData;
    if(!data||Object.keys(data).sort().join(',')!=='catalog,deviceId,registry,version,workspaces'||data.version!==1||data.deviceId!==input.deviceId||!Array.isArray(data.registry)||data.registry.length>50||!Array.isArray(data.workspaces?.workspaces)||!Array.isArray(data.catalog?.devices))throw Error('Invalid managed setup data');
    const own=data.registry.filter(entry=>entry.deviceId===input.deviceId);
    if(own.length!==1||!own[0].deviceIdentity?.publicKey||!crypto.createPublicKey(own[0].deviceIdentity.publicKey).export({type:'spki',format:'der'}).equals(der))throw Error('Managed setup identity mismatch');
    const bytes=Buffer.from(JSON.stringify(data));if(bytes.length>128000)throw Error('Managed setup data exceeds budget');
    const target=path.join(userData,'managed-device-data.json'),temp=target+'.'+process.pid;
    if(fs.existsSync(target)&&(!fs.lstatSync(target).isFile()||fs.lstatSync(target).isSymbolicLink()))throw Error('Unsafe managed setup data');
    fs.writeFileSync(temp,bytes,{flag:'wx',mode:0o600});fs.renameSync(temp,target);
    const initial=await call('inventory'),status=await call('status');
    if(initial.deviceId!==input.deviceId||status.supervisor?.capabilities?.runtimeReleaseVersion!==1)throw Error('Runtime native bootstrap is required');
    const receipt=await call('promote',{runtimeGitRelease:input.runtimeRelease,generationId:input.generationId,
      expectedActiveGenerationId:initial.activeGenerationId,completion:'serving'});
    if(receipt.success!==true||receipt.deployServing?.gitCommit!==input.runtimeRelease.source)throw Error('Runtime serving proof failed');
    const observed=await call('inventory');
    if(observed.deviceId!==input.deviceId||observed.activeGenerationId!==receipt.activeGenerationId)throw Error('Runtime serving owner changed');
    return observed;
  }
  if(input.action==='maintenance-status'){
    if(typeof input.jobId!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(input.jobId))throw Error('Invalid maintenance identity');
    const root=path.join(userData,'pipeline-maintenance'),journal=path.join(root,input.jobId+'.json');
    if(fs.lstatSync(root).isSymbolicLink()||fs.lstatSync(journal).isSymbolicLink())throw Error('Unsafe maintenance journal');
    const prior=JSON.parse(fs.readFileSync(journal,'utf8')),receipt=prior.receipt;
    if(prior.deviceId!==input.deviceId||prior.jobId!==input.jobId||receipt?.deviceId!==input.deviceId||!receipt.taskId||!receipt.runId)throw Error('Maintenance receipt unavailable');
    const response=await fetch(new URL('/agents/root-agent/tools/execute',origin),{method:'POST',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json','Connection':'close'},body:JSON.stringify({params:{name:'p1_task',arguments:{action:'get_run',taskId:receipt.taskId,runId:receipt.runId,x_aglit_ai_tool_reason:'Observe completion of the existing Pipeline cleanup workflow without launching another run'}}}),signal:AbortSignal.timeout(30000)});
    const output=await response.json(),value=output.result?._meta?.result;
    if(!response.ok||output.result?.isError||value?.success!==true||value.taskId!==receipt.taskId||value.run?.id!==receipt.runId||value.run.taskId!==receipt.taskId)throw Error('Cleanup completion binding unavailable');
    const metrics=await computerMetrics(),status=value.run.status;
    let state='pending',reason=value.activity?.blocker?.kind==='approval'?'approval-required':'running';
    if(['failed','cancelled','canceled'].includes(status)){state='failed';reason=status==='failed'?'task-failed':'cancelled';}
    else if(['completed','succeeded'].includes(status)&&value.activity?.status==='available'&&!value.activity.blocker){
      const measured=Number.isSafeInteger(metrics.diskFreeBytes)&&metrics.diskFreeBytes>=0&&
        metrics.sampledAt<=Date.now()&&Date.now()-metrics.sampledAt<=120000;
      state=measured?'succeeded':'failed';reason=measured?'none':'capacity-unavailable';
    }
    return {deviceId:input.deviceId,taskId:receipt.taskId,runId:receipt.runId,checkedAt:Date.now(),state,reason,diskFreeBytes:metrics.diskFreeBytes,minimumFreeBytes:50e9};
  }
  if(input.action==='maintenance'){
    if(typeof input.jobId!=='string'||! /^[A-Za-z0-9._-]{1,128}$/.test(input.jobId))throw Error('Invalid maintenance request identity');
    const root=path.join(userData,'pipeline-maintenance');fs.mkdirSync(root,{recursive:true,mode:0o700});
    if(fs.lstatSync(root).isSymbolicLink())throw Error('Maintenance journal must not be a symlink');
    const toolsParent=path.join(root,'tools'),toolsRoot=path.join(toolsParent,input.maintenanceBundle.revision);
    for(const folder of [toolsParent,toolsRoot]){
      if(fs.existsSync(folder)&&(!fs.lstatSync(folder).isDirectory()||fs.lstatSync(folder).isSymbolicLink()))throw Error('Unsafe cleanup tools directory');
      if(!fs.existsSync(folder))fs.mkdirSync(folder,{mode:0o700});
    }
    for(const file of cleanupFiles){
      const target=path.join(toolsRoot,file.name);
      if(fs.existsSync(target)){
        if(!fs.lstatSync(target).isFile()||fs.lstatSync(target).isSymbolicLink()||crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex')!==file.sha256)throw Error('Existing cleanup tools changed');
      }else{
        const fd=fs.openSync(target,'wx',0o600);try{fs.writeSync(fd,file.bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      }
    }
    const cleanupGuidance='Read the canonical code-owned skill directly at '+path.join(toolsRoot,'SKILL.md')+'. Reviewed native collectors are adjacent; pass the verified owning generation root explicitly. Source revision: '+input.maintenanceBundle.revision+'. Use the installed code-owned system prompt and authoritative tool schemas. No repository clone or local catalog search is required.';
    const journal=path.join(root,input.jobId+'.json');
    if(fs.existsSync(journal)){
      const prior=JSON.parse(fs.readFileSync(journal,'utf8'));
      if(prior.deviceId!==input.deviceId||prior.jobId!==input.jobId)throw Error('Maintenance journal binding mismatch');
      if(prior.receipt)return prior.receipt;
      throw Error('Maintenance launch is unconfirmed; inspect the recorded task before retrying');
    }
    const lock=path.join(root,'request.lock');const lockFd=fs.openSync(lock,'wx',0o600);fs.writeSync(lockFd,JSON.stringify({pid:process.pid,jobId:input.jobId}));
    try{
      const writeJournal=value=>{const temp=journal+'.'+process.pid+'.tmp';const fd=fs.openSync(temp,'wx',0o600);try{fs.writeSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,journal);};
      const tool=async args=>{
        const response=await fetch(new URL('/agents/root-agent/tools/execute',origin),{method:'POST',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json','Connection':'close'},body:JSON.stringify({params:{name:'p1_task',arguments:{...args,x_aglit_ai_tool_reason:'Run the operator-requested Pipeline cleanup workflow on this verified device'}}}),signal:AbortSignal.timeout(30000)});
        const output=await response.json();const value=output.result?._meta?.result;
        if(!response.ok||output.result?.isError||value?.success!==true){
          const phase=['list','get','get_run','create','run','continue'].includes(args.action)?args.action:'request';
          throw Error('Device cleanup task '+phase+' failed ('+response.status+')');
        }
        return value;
      };
      const key='pipeline-device-maintenance:'+input.deviceId;
      const listed=await tool({action:'list',search:'Pipeline Device Cleanup',limit:20,summary_only:false});
      if(listed.hasMore)throw Error('Pipeline cleanup task lookup is incomplete');
      const matches=(listed.tasks||[]).filter(task=>task.isSystemTask===true&&task.systemTaskKey===key);
      if(matches.length>1)throw Error('Multiple Pipeline cleanup tasks require inspection');
      const objective='Run guarded maintenance on this original device only. Target at least 50 GB free disk (50,000,000,000 bytes). Use the aglit-computer-cleanup skill and existing supported worktree, committed-source and installed-generation collectors. Preserve serving and rollback installs, active providers, sessions, worktrees with dirty or unmerged work, recent checkouts, pinned generations, unknown owners and active build/deploy locks. Never access or relocate the physical host, reset OS permissions, purge user data, kill unrelated processes, or create recurring schedules. Measure guest disk, RAM, CPU/load and TCP sockets before and after. Record each removed and protected resource with its reason, observed free-space delta and remaining shortfall. A requested cleanup is not a completed cleanup; finish only after fresh capacity readback, or report the exact protected blockers.';
      const capacityObjective='Run this original device’s Pipeline cleanup workflow toward 50,000,000,000 free bytes. Preserve the original task/chat, native approvals, active source/work, serving and rollback installs. Do not create a schedule or run removed test/formatting tooling. '+cleanupGuidance+' Record verified deletions, protected items and actual net free-byte change.';
      const buildObjective='Delete all disposable build scratch, compiled outputs and caches on this original device, preserving source edits, serving and rollback installs, active/unknown owners, credentials and native approvals. Use the existing Pipeline task/chat; do not create schedules or run removed test/formatting tooling. '+cleanupGuidance+' Record each verified deletion and protected resource with actual before/after disk capacity. Report remaining blockers; a queued task or completed model turn is not proof of deletion.';
      const runObjective=input.buildsOnly?buildObjective:capacityObjective;
      let task=matches[0];
      if(!task){
        const created=await tool({action:'create',status:'active',name:'Pipeline Device Cleanup',description:'Manual Pipeline maintenance for device '+input.deviceId,source:'system',isSystemTask:true,systemTaskKey:key,complexity:'low',priority:'p2',trigger:[],sequence:{tool:{id:'pipeline-device-cleanup',type:'call-tool',label:'Clean this device',config:{toolId:'p1_chat',agentId:'root-agent',arguments:{action:'send_message',message:objective,create_session_id:'{{workflow.sessionId}}'},metadata:{taskExecution:{autoApproveTools:true}}}}}});
        task=created.task;
      }
      if(!task?.id||! /^[A-Za-z0-9._-]{1,128}$/.test(task.id))throw Error('Pipeline cleanup task is unavailable');
      task=(await tool({action:'get',taskId:task.id})).task;
      if(!task||task.status!=='active'||task.isSystemTask!==true||task.systemTaskKey!==key||!Array.isArray(task.trigger)||task.trigger.length||task.chatTarget?.deviceId!==input.deviceId)throw Error('Pipeline cleanup task is paused, changed or outside this device');
      const graph=task.sequence,node=graph?.tool,cfg=node?.config,args=cfg?.arguments;
      if(!graph||Object.keys(graph).some(k=>k!=='tool')||node?.id!=='pipeline-device-cleanup'||node.type!=='call-tool'||cfg?.toolId!=='p1_chat'||cfg.agentId!=='root-agent'||Object.keys(cfg).some(k=>!['toolId','agentId','arguments','metadata'].includes(k))||!args||Object.keys(args).some(k=>!['action','message','create_session_id'].includes(k))||args.action!=='send_message'||args.message!==objective||args.create_session_id!=='{{workflow.sessionId}}'||typeof cfg.metadata?.taskExecution?.autoApproveTools!=='boolean'||Object.keys(cfg.metadata).some(k=>k!=='taskExecution')||Object.keys(cfg.metadata.taskExecution).some(k=>k!=='autoApproveTools'))throw Error('Pipeline cleanup task no longer matches the guarded workflow');
      if(task.latestRunStatus==='paused')throw Error('Existing cleanup run is paused; preserve it');
      // Reuse a verified Pipeline-owned in-flight run instead of launching a duplicate.
      const entries=fs.readdirSync(root);if(entries.length>100)throw Error('Maintenance receipt lookup is incomplete');
      const priorRuns=[];
      for(const name of entries.filter(n=>/^[A-Za-z0-9._-]{1,128}\.json$/.test(n)&&n!==input.jobId+'.json')){
        const filename=path.join(root,name),stat=fs.lstatSync(filename);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>65536)continue;
        const prior=JSON.parse(fs.readFileSync(filename,'utf8')),receipt=prior.receipt;
        if(prior.deviceId===input.deviceId&&name===prior.jobId+'.json'&&receipt?.deviceId===input.deviceId&&receipt.state==='requested'&&receipt.minimumFreeBytes===50e9&&receipt.taskId===task.id&&/^[A-Za-z0-9._-]{1,128}$/.test(receipt.runId)&&Number.isSafeInteger(receipt.requestedAt))priorRuns.push({jobId:prior.jobId,receipt});
      }
      priorRuns.sort((a,b)=>b.receipt.requestedAt-a.receipt.requestedAt);
      for(const prior of priorRuns.slice(0,3)){
        if(task.latestRunId&&task.latestRunId!==prior.receipt.runId)continue;
        const value=await tool({action:'get_run',taskId:task.id,runId:prior.receipt.runId});
        if(value.taskId!==task.id||value.run?.id!==prior.receipt.runId||value.run.taskId!==task.id)throw Error('Existing cleanup run binding changed');
        if(value.run.status==='paused')throw Error('Existing cleanup run is paused; preserve it');
        const durable=value.durable_state;
        // Only a new standalone operator cleanup request may continue a completed
        // provider turn whose task remains active. Conditional/user waits and
        // automatic deployment workflows retain their pause.
        const manualPaused=input.buildsOnly===true&&durable?.status==='paused'&&durable.wait_reason===null&&durable.wait_condition===null&&value.task?.status==='active'&&value.activity?.provider_owner_present===false&&!value.activity?.blocker;
        if(value.run.status==='running'&&(durable?.status==='running'||manualPaused)&&value.activity?.status==='available'&&value.activity?.blocker?.kind!=='input'){
          {
            const sessionId=prior.receipt.sessionId;
            if(!sessionId)throw Error('Existing cleanup session is unavailable; preserve the run');
            if(sessionId!==task.chatTarget.sessionId||value.activity?.session_id!==sessionId)throw Error('Existing cleanup session binding changed');
            // Autopilot changes only this persisted Pipeline-owned chat. Native
            // collectors still enforce ownership/pins; no task hold is resumed.
            const modeResponse=await fetch(new URL('/agents/root-agent/tools/execute',origin),{method:'POST',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json','Connection':'close'},body:JSON.stringify({params:{name:'p1_chat',arguments:{action:'set_agent_mode',session_id:sessionId,agent_id:'root-agent',auto_approve_tools:true,tool_approval_mode:'all',x_aglit_ai_tool_reason:'Enable operator-authorized autopilot only for this verified Pipeline cleanup workflow'}}}),signal:AbortSignal.timeout(30000)});
            const modeOutput=await modeResponse.json(),mode=modeOutput.result?.structuredContent;
            if(!modeResponse.ok||modeOutput.result?.isError||mode?.success!==true||mode.toolApprovalMode!=='all'||modeOutput.result?._meta?.sessionId!==sessionId)throw Error('Pipeline cleanup autopilot was not confirmed');
            const continued=await tool({action:'continue',objective:runObjective,employee_instructions:runObjective,task_id:task.id,run_id:prior.receipt.runId,session_id:sessionId,send_follow_up:true,focus:false});
            if(continued.decision!=='continued'||continued.selectedTaskId!==task.id||continued.selectedChatSessionId!==sessionId||continued.followUpQueued!==true)throw Error('Build cleanup follow-up was not confirmed');
          }
          const metrics=await computerMetrics();const receipt={...prior.receipt,requestedAt:Date.now(),diskFreeBytesBefore:metrics.diskFreeBytes};
          writeJournal({deviceId:input.deviceId,jobId:input.jobId,taskId:task.id,scope:input.buildsOnly?'builds':'capacity',reusedFromJobId:prior.jobId,receipt});return receipt;
        }
        if(!['completed','succeeded','failed','cancelled','canceled'].includes(value.run.status))throw Error('Existing cleanup owner is unconfirmed; preserve it');
      }
      if(['pending','queued','running','starting','waiting'].includes(task.latestRunStatus)||task.latestRunId&&!task.latestRunStatus)throw Error('Existing cleanup run is busy or unconfirmed');
      const metrics=await computerMetrics();
      writeJournal({deviceId:input.deviceId,jobId:input.jobId,taskId:task.id,phase:'requesting',requestedAt:Date.now()});
      const launched=await tool({action:'run',taskId:task.id,triggerSource:'manual',autoApproveTools:true,arguments:{message:runObjective}});
      if(launched.taskId!==task.id||typeof launched.runId!=='string'||! /^[A-Za-z0-9._-]{1,128}$/.test(launched.runId)||launched.status!=='started')throw Error('Device cleanup task launch was not confirmed');
      const receipt={deviceId:input.deviceId,taskId:task.id,runId:launched.runId,...(launched.sessionId?{sessionId:launched.sessionId}:{}),requestedAt:Date.now(),state:'requested',diskFreeBytesBefore:metrics.diskFreeBytes,minimumFreeBytes:50e9};
      writeJournal({deviceId:input.deviceId,jobId:input.jobId,taskId:task.id,scope:input.buildsOnly?'builds':'capacity',receipt});
      return receipt;
    }finally{fs.closeSync(lockFd);fs.unlinkSync(lock);}
  }
  const before=await call('inventory');if(before.deviceId!==input.deviceId)throw Error('Guest device binding mismatch');
  if(input.action==='permission-reset'){
    if(process.platform!=='darwin'||before.activeGenerationId!==input.expectedActiveGenerationId)throw Error('Permission reset target changed or unsupported');
    const {execFileSync}=require('node:child_process');
    execFileSync('/usr/bin/tccutil',['reset','All','ai.aglit.desktop'],{timeout:15000,stdio:'pipe'});
  }
  if(input.action==='sanity'){
    if(!before.activeGenerationId||before.untrackedRuntimeCount!==0)throw Error('No active runtime or untracked runtime roots present');
    const health=await call('canary/'+encodeURIComponent(before.activeGenerationId)+'/health');
    if(health.success!==true||health.generationId!==before.activeGenerationId||health.activeGenerationId!==before.activeGenerationId)throw Error('Serving runtime sanity check failed');
    const sample=await deviceHealth();if(!sample.supervisorReachable||!sample.healthCheckedAt||Date.now()-sample.healthCheckedAt>120000||sample.activeGenerationId!==before.activeGenerationId||sample.generationId!==before.activeGenerationId||sample.supervisorPid!==before.supervisorPid||sample.mainHealthy!==true||sample.remoteHealthy!==true)throw Error('Fresh serving app health was not verified');
  }
  if(input.action==='rollback')await call('rollback',{generationId:input.generationId,expectedActiveGenerationId:input.expectedActiveGenerationId,force:input.force===true});
  let result=input.action==='rollback'?await call('inventory'):before;
  if(result.deviceId!==input.deviceId)throw Error('Guest device binding changed');
  const localOperationState=()=>{
    try{
      const {execFileSync}=require('node:child_process');
      const commands=process.platform==='win32'
        ?execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','Get-CimInstance Win32_Process | Select-Object -ExpandProperty CommandLine'],{encoding:'utf8',timeout:10000,maxBuffer:2000000})
        :execFileSync('/bin/ps',['-axo','args='],{encoding:'utf8',timeout:5000,maxBuffer:2000000});
      return commands.split('\n').some(line=>/deploy(?:-remote|-managed)-(?:mac|windows)|packages[\\/]desktop-app[\\/]scripts[\\/]deploy\.js/.test(line)&&!line.includes('--build-only'))?'active':'idle';
    }catch{return 'unknown';}
  };
  if(result.operationState)result.operationEvidence='supervisor-counter';
  if(input.action==='verify-legacy-controller'&&result.operationState===undefined){
    result.legacyControllerVerification='ineligible';
    const quiet=()=>result.activeGenerationId&&result.untrackedRuntimeCount===0&&!result.generations.some(g=>['starting','draining'].includes(g.status));
    if(quiet()&&localOperationState()==='idle'){
      result.legacyControllerVerification='rejected';
      try{
        // Existing adoption verifies manifests, standby health, state version/layout
        // and idle ownership inside the controller. No force, rebind or generation promotion.
        const health=await call('canary/'+encodeURIComponent(before.activeGenerationId)+'/health');
        if(health.success!==true||health.activeGenerationId!==before.activeGenerationId)throw Error('Legacy serving health is unavailable');
        const status=await call('status');
        if(status.supervisor?.capabilities?.controllerServiceAdoptionVersion!==1||status.supervisor?.activeGenerationId!==before.activeGenerationId)throw Error('Preserving controller adoption is unavailable');
        const verified=await call('restart-supervisor',{});
        const after=await call('inventory');
        const fingerprint=r=>JSON.stringify(r.generations.map(g=>({id:g.id,pid:g.pid,live:g.live,status:g.status,gitCommit:g.gitCommit})).sort((a,b)=>a.id.localeCompare(b.id)));
        if(verified.success===true&&verified.supervisor?.activeGenerationId===before.activeGenerationId&&
           after.deviceId===input.deviceId&&after.supervisorPid===before.supervisorPid&&after.activeGenerationId===before.activeGenerationId&&
           after.operationState==='idle'&&after.untrackedRuntimeCount===0&&fingerprint(after)===fingerprint(before)&&localOperationState()==='idle'){
          result={...after,operationState:'idle',operationEvidence:'guarded-controller-adoption',legacyControllerVerification:'accepted'};
        }
      }catch{
        // A rejected/unfinished adoption leaves the original ownership quarantine intact.
      }
    }
  }
  if(result.operationState==='idle'){
    const local=localOperationState();
    if(local==='active')result.operationState='active';
    if(local==='unknown'){delete result.operationState;delete result.operationEvidence;}
  }
  result.computerMetrics=await computerMetrics();
  const health=await deviceHealth();
  if(!health.supervisorReachable||health.supervisorPid===result.supervisorPid&&health.activeGenerationId===result.activeGenerationId)result.health=health;
  // Emit only the schema-backed inventory, never SDK config or local paths.
  return result;
}
module.exports={control};
