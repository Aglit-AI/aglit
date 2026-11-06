'use strict';
// Executed on the registered guest over existing SSH. Credentials never leave it.
async function control(input) {
  if(!input||typeof input!=='object'||Array.isArray(input)||!['managed-runtime','inventory','metrics','sanity','rollback','permission-reset','verify-legacy-controller','maintenance','maintenance-status'].includes(input.action)||!/^([a-f0-9]{16})$/.test(input.deviceId)||!/^([a-f0-9]{64})$/.test(input.fingerprint))throw Error('Invalid guest control input');
  const keys=['action','deviceId','fingerprint',...(input.action==='managed-runtime'?['jobId','source','archiveSha256','baselineFingerprint','localArchive']:input.action==='rollback'?['generationId','expectedActiveGenerationId','force']:input.action==='permission-reset'?['expectedActiveGenerationId']:input.action==='maintenance'?['jobId','buildsOnly','maintenanceBundle','context','physicalHost']:input.action==='maintenance-status'?['jobId','context','physicalHost']:[])];
  if(Object.keys(input).some(key=>!keys.includes(key)))throw Error('Unknown guest control input');
  if(input.buildsOnly!==undefined&&typeof input.buildsOnly!=='boolean')throw Error('Invalid build cleanup scope');
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
  let cleanupFiles;
  if(input.action==='maintenance'){
    const bundle=input.maintenanceBundle;
    const names=['SKILL.md','references/allocation.md','references/build-admission.md','references/dependency-retention.md','references/dependency-sharing.md','references/desktop-maintenance.md','references/diagnostics.md','references/generations.md','references/mobile-outputs.md','references/model-packages.md','references/native-copying.md','references/pipeline-storage.md','references/scheduling.md','references/tooling-lifecycle.md','references/tracked-media.md','references/windows-cleanup.md','references/worktrees.md','prune-dev-generations.js','inspect-dev-generation-windows.ps1','remove-managed-windows-staging.ps1','remove-managed-windows-deployments.ps1','inspect-managed-windows-deployment.ps1'];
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
      ?execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command','(Get-NetTCPConnection -ErrorAction Stop | Measure-Object).Count'],{encoding:'utf8',timeout:5000,maxBuffer:256000})
      :execFileSync('/usr/sbin/netstat',['-an'],{encoding:'utf8',timeout:5000,maxBuffer:256000});
    const count=process.platform==='win32'?Number(output.trim()):output.split('\n').filter(line=>/^tcp[46]?\s/.test(line)).length;
    if(Number.isSafeInteger(count)&&count>=0)metrics.socketCount=count;
  }catch{}
  return metrics;
  }
  async function sdkReadiness(){
    const started=Date.now(),ipcDir=path.join(userData,'ipc'),configPath=path.join(ipcDir,'sdk-ipc.json');
    let transport='unknown',raw,configuration;
    const result=(state,reason)=>({checkedAt:Date.now(),state,transport,reason,durationMs:Math.min(120000,Math.max(0,Date.now()-started))});
    function readPrivateConfiguration(){
      const directory=fs.lstatSync(ipcDir);
      if(!directory.isDirectory()||directory.isSymbolicLink()||fs.realpathSync(ipcDir)!==path.resolve(ipcDir))throw Error('Invalid private SDK directory');
      if(process.platform==='win32'){
        // Windows modes/UIDs do not describe ACLs. Verify the original profile's ACL locally.
        const script="$ErrorActionPreference='Stop'; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; foreach($p in @($env:AGLIT_PIPELINE_PRIVATE_IPC,$env:AGLIT_PIPELINE_PRIVATE_SDK_CONFIG)){ $acl=Get-Acl -LiteralPath $p; if(([Security.Principal.NTAccount]$acl.Owner).Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid){exit 1}; foreach($rule in $acl.Access){if($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18','S-1-5-32-544')){exit 1}} }; [Console]::Out.Write('private')";
        const proof=require('node:child_process').execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_PIPELINE_PRIVATE_IPC:ipcDir,AGLIT_PIPELINE_PRIVATE_SDK_CONFIG:configPath},encoding:'utf8',timeout:3000,maxBuffer:4096,windowsHide:true});
        if(proof!=='private')throw Error('Invalid private SDK ACL');
      }else if(directory.uid!==process.getuid()||(directory.mode&0o077)!==0)throw Error('Invalid private SDK directory');
      const before=fs.lstatSync(configPath);
      if(!before.isFile()||before.isSymbolicLink())throw Error('Invalid private SDK configuration');
      const fd=fs.openSync(configPath,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
      try{
        const stat=fs.fstatSync(fd);
        if(!stat.isFile()||stat.dev!==before.dev||stat.ino!==before.ino||stat.size>16384||
          process.platform!=='win32'&&(stat.uid!==process.getuid()||(stat.mode&0o077)!==0))throw Error('Invalid private SDK configuration');
        const bytes=Buffer.alloc(16385);let length=0,count;
        while(length<bytes.length&&(count=fs.readSync(fd,bytes,length,bytes.length-length,null))>0)length+=count;
        if(length>16384)throw Error('Invalid private SDK configuration');
        return bytes.subarray(0,length).toString('utf8');
      }finally{fs.closeSync(fd);}
    }
    try{raw=readPrivateConfiguration();configuration=JSON.parse(raw);}
    catch(error){return result('blocked',error.code==='ENOENT'?'configuration-missing':'configuration-invalid');}
    if(['unix','pipe','xpc'].includes(configuration?.transport))transport=configuration.transport;
    if(configuration?.version!==1||transport==='unknown'||typeof configuration.token!=='string'||
      !configuration.token.trim()||configuration.token.length>8192)return result('blocked','configuration-invalid');
    // XPC currently has no handshake-only native capability. Never substitute its Unix fallback.
    if(transport==='xpc')return result('unknown','transport-unsupported');
    const endpoint=configuration.endpoint;let endpointStat;
    if(typeof endpoint!=='string'||!endpoint||endpoint.length>2048||endpoint.includes('\0'))return result('blocked','configuration-invalid');
    if(transport==='unix'){
      if(process.platform==='win32'||!path.isAbsolute(endpoint)||path.dirname(endpoint)!==ipcDir||
        !/^sdk(?:-[A-Za-z0-9._-]{1,96})?\.sock$/.test(path.basename(endpoint)))return result('blocked','configuration-invalid');
      try{
        const socket=fs.lstatSync(endpoint);endpointStat=socket;
        if(!socket.isSocket()||socket.isSymbolicLink()||socket.uid!==process.getuid()||(socket.mode&0o077)!==0)return result('blocked','configuration-invalid');
      }catch(error){return result('blocked',error.code==='ENOENT'?'endpoint-unavailable':'configuration-invalid');}
    }else if(process.platform!=='win32'||!/^\\\\\.\\pipe\\aglit-ai-sdk-[a-f0-9]{12}(?:[a-f0-9]{4})?$/.test(endpoint))return result('blocked','configuration-invalid');
    return new Promise(resolve=>{
      const net=require('node:net');let socket,settled=false,connected=false,buffer='';
      const finish=(state,reason)=>{
        if(settled)return;settled=true;clearTimeout(timer);socket?.destroy();
        try{if(readPrivateConfiguration()!==raw){resolve(result('unknown','configuration-changed'));return;}}
        catch{resolve(result('unknown','configuration-changed'));return;}
        resolve(result(state,reason));
      };
      const timer=setTimeout(()=>finish('blocked','timeout'),8000);
      try{
        socket=net.createConnection(endpoint);socket.setEncoding('utf8');
        socket.once('connect',()=>{
          if(settled)return;connected=true;
          if(transport==='unix')try{
            const directory=fs.lstatSync(ipcDir),current=fs.lstatSync(endpoint);
            if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid()||(directory.mode&0o077)!==0||
              fs.realpathSync(ipcDir)!==path.resolve(ipcDir)||!current.isSocket()||current.isSymbolicLink()||
              current.dev!==endpointStat.dev||current.ino!==endpointStat.ino||current.uid!==process.getuid()||(current.mode&0o077)!==0){finish('blocked','configuration-invalid');return;}
          }catch{finish('blocked','endpoint-unavailable');return;}
          socket.write(JSON.stringify({type:'handshake',token:configuration.token})+'\n');
        });
        socket.on('data',chunk=>{
          buffer+=chunk;if(Buffer.byteLength(buffer)>8192){finish('blocked','protocol-invalid');return;}
          const end=buffer.indexOf('\n');if(end<0)return;
          let reply;try{reply=JSON.parse(buffer.slice(0,end));}catch{finish('blocked','protocol-invalid');return;}
          if(reply?.type!=='handshake'||typeof reply.ok!=='boolean'){finish('blocked','protocol-invalid');return;}
          if(reply.ok===false){finish('blocked',reply.error==='unauthorized'?'auth-denied':reply.error==='handshake_timeout'?'timeout':'protocol-invalid');return;}
          finish(reply.version===1?'ready':'blocked',reply.version===1?'none':'protocol-invalid');
        });
        socket.once('error',()=>finish('blocked','endpoint-unavailable'));
        socket.once('close',()=>finish('blocked',connected?'protocol-invalid':'endpoint-unavailable'));
      }catch{finish('blocked','endpoint-unavailable');}
    });
  }
  async function deviceHealth(){
    const sdk=await sdkReadiness();
    const health={checkedAt:Date.now(),sdk,supervisorReachable:false,guardedRollback:false,supervisorPid:null,activeGenerationId:null,generationId:null,healthCheckedAt:null,mainHealthy:null,remoteHealthy:null,publicAliasCheckedAt:null,publicAliasHealthy:null,publicAliasGenerationId:null,state:'unknown',reason:'probe-unavailable'};
    try{
      const credential=JSON.parse(fs.readFileSync(path.join(userData,'ipc','sdk-ipc.json'),'utf8'));
      const endpoint=new URL(credential.httpBaseUrl||'http://127.0.0.1:49118');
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
  // Deploy capacity is a native measurement, not an AI cleanup request. Keep
  // every existing cleanup task, pause, approval and journal untouched.
  if(input.action==='maintenance'&&input.buildsOnly===false){
    if(typeof input.jobId!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(input.jobId)||typeof input.physicalHost!=='string'||!/^[a-z0-9-]+\.tailnet\.ts\.net$/.test(input.physicalHost))throw Error('Original deploy capacity identity required');
    const metrics=await computerMetrics(),now=Date.now();
    if(Number.isSafeInteger(metrics.sampledAt)&&metrics.sampledAt<=now&&now-metrics.sampledAt<=120000&&Number.isSafeInteger(metrics.diskFreeBytes)&&metrics.diskFreeBytes>=50e9)
      return {kind:'aglit-native-deploy-capacity-v1',state:'capacity-satisfied',deviceId:input.deviceId,physicalHost:input.physicalHost,deviceFingerprint:input.fingerprint,checkedAt:metrics.sampledAt,diskFreeBytes:metrics.diskFreeBytes,minimumFreeBytes:50e9};
  }
  const sdk=JSON.parse(fs.readFileSync(path.join(userData,'ipc','sdk-ipc.json'),'utf8'));
  if(!sdk.token)throw Error('Guest SDK credential unavailable');
  const origin=new URL(sdk.httpBaseUrl||'http://127.0.0.1:49118');
  if(!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||origin.protocol!=='http:')throw Error('SDK control must remain loopback');
  const call=async(action,body)=>{
    const response=await fetch(new URL('/__aglit/deploy/'+action,origin),{method:body?'POST':'GET',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json','Connection':'close'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(body?180000:15000)});
    if(!response.ok)throw Error('Supervisor '+action+' failed: '+response.status);return response.json();
  };
  let maintenanceScope;
  if(['maintenance','maintenance-status'].includes(input.action)){
    const scope=input.context,valid=value=>typeof value==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(value);
    if(!scope||typeof scope!=='object'||Array.isArray(scope)||Object.keys(scope).length!==3||!['employeeId','taskId','sessionId'].every(key=>valid(scope[key]))||scope.employeeId==='root-agent')throw Error('Canonical employee maintenance context required');
    const query=new URLSearchParams({employeeId:scope.employeeId,deviceId:input.deviceId,includeMessages:'false',includeToolExecutions:'false',includeFullToolData:'false',messageLimit:'1',toolExecutionLimit:'1'});
    const response=await fetch(new URL('/chats/'+encodeURIComponent(scope.sessionId)+'?'+query,origin),{headers:{'x-aglit-sdk-authorization':sdk.token,'Connection':'close'},signal:AbortSignal.timeout(15000)});
    const chat=await response.json(),conversation=chat?.conversation,tasks=[conversation?.taskId,conversation?.sessionContext?.taskId].filter(value=>value!==undefined&&value!==null);
    if(!response.ok||chat.success!==true||conversation?.id!==scope.sessionId||conversation.employeeId!==scope.employeeId||conversation.sessionContext?.deviceId!==input.deviceId||!tasks.length||tasks.some(id=>id!==scope.taskId))throw Error('Canonical employee maintenance chat differs');
    maintenanceScope=scope;
  }
  async function maintenanceTool(args,reason){
    const id=crypto.randomUUID(),response=await fetch(new URL('/agents/'+encodeURIComponent(maintenanceScope.employeeId)+'/tools/execute',origin),{method:'POST',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json','Connection':'close'},body:JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'p1_task',arguments:{...args,x_aglit_ai_tool_reason:reason,x_aglit_ai_risk_score:0}},context:{employeeId:maintenanceScope.employeeId,sessionId:maintenanceScope.sessionId},_meta:{sessionId:maintenanceScope.sessionId,conversationSessionId:maintenanceScope.sessionId,requestedToolExecutionId:id,useDesktopApprovals:true}}),signal:AbortSignal.timeout(30000)});
    const output=await response.json(),value=output.result?._meta?.result;
    if(!response.ok||output.result?.isError||value?.success!==true){const phase=['list','list_runs','get','get_run','create','run','continue'].includes(args.action)?args.action:'request';throw Error('Device cleanup task '+phase+' failed ('+response.status+')');}
    return value;
  }
  if(input.action==='maintenance-status'){
    if(typeof input.jobId!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(input.jobId))throw Error('Invalid maintenance identity');
    const root=path.join(userData,'pipeline-maintenance'),journal=path.join(root,input.jobId+'.json');
    if(fs.lstatSync(root).isSymbolicLink()||fs.lstatSync(journal).isSymbolicLink())throw Error('Unsafe maintenance journal');
    const prior=JSON.parse(fs.readFileSync(journal,'utf8')),receipt=prior.receipt;
    if(prior.deviceId!==input.deviceId||prior.jobId!==input.jobId||receipt?.deviceId!==input.deviceId||!receipt.taskId||!receipt.runId)throw Error('Maintenance receipt unavailable');
    const value=await maintenanceTool({action:'get_run',taskId:receipt.taskId,runId:receipt.runId},'Observe completion of the existing Pipeline cleanup workflow without launching another run');
    if(value.taskId!==receipt.taskId||value.run?.id!==receipt.runId||value.run.taskId!==receipt.taskId)throw Error('Cleanup completion binding unavailable');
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
    for(const folder of [toolsParent,toolsRoot,path.join(toolsRoot,'references')]){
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
    const cleanupGuidance='Read the canonical code-owned skill directly at '+path.join(toolsRoot,'SKILL.md')+'. Read only the relevant linked reference under its references directory. Reviewed native collectors are adjacent; pass the verified owning generation root explicitly. Source revision: '+input.maintenanceBundle.revision+'. Use the installed code-owned system prompt and authoritative tool schemas. No repository clone or local catalog search is required.';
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
      const tool=args=>maintenanceTool(args,'Run the operator-requested Pipeline cleanup workflow on this verified device');
      const key='pipeline-device-maintenance:'+input.deviceId;
      // A prior private receipt identifies the original workflow directly. Broad
      // text search also matches its historical Aide review descendants; do not
      // replace that known task because a bounded discovery page is incomplete.
      const journalNames=fs.readdirSync(root);if(journalNames.length>100)throw Error('Maintenance receipt lookup is incomplete');
      const journalTasks=new Set();
      for(const name of journalNames.filter(name=>/^[A-Za-z0-9._-]{1,128}\.json$/.test(name))){
        const file=path.join(root,name),stat=fs.lstatSync(file);
        if(!stat.isFile()||stat.isSymbolicLink()||stat.size>65536||process.platform!=='win32'&&(stat.uid!==process.getuid()||(stat.mode&0o022)!==0))throw Error('Private original maintenance journal required');
        const prior=JSON.parse(fs.readFileSync(file,'utf8')),receipt=prior.receipt;
        if(prior.deviceId===input.deviceId&&name===prior.jobId+'.json'&&receipt?.deviceId===input.deviceId&&receipt.taskId===prior.taskId&&receipt.state==='requested'&&receipt.minimumFreeBytes===50e9&&/^[A-Za-z0-9._-]{1,128}$/.test(receipt.taskId)&&/^[A-Za-z0-9._-]{1,128}$/.test(receipt.runId)&&/^[A-Za-z0-9._-]{1,128}$/.test(receipt.sessionId))journalTasks.add(receipt.taskId);
      }
      if(journalTasks.size>1)throw Error('Multiple Pipeline cleanup tasks require inspection');
      // Historical task descriptions can match the cleanup name. Resolve all
      // live/paused owners first, retaining the pause and duplicate-owner gates.
      const candidates=[];
      if(journalTasks.size)candidates.push((await tool({action:'get',taskId:[...journalTasks][0]})).task);
      else for(const status of ['active','paused']){
        const page=await tool({action:'list',search:'Pipeline Device Cleanup',status,limit:100,summary_only:false});
        if(page.hasMore)throw Error('Pipeline cleanup task lookup is incomplete');
        candidates.push(...(page.tasks||[]));
      }
      let matches=candidates.filter(task=>task?.isSystemTask===true&&task.systemTaskKey===key);
      if(journalTasks.size&&!matches.length)throw Error('Original journal cleanup task changed; preserve it');
      if(!matches.length){
        const listed=await tool({action:'list',search:'Pipeline Device Cleanup',limit:100,summary_only:false});
        if(listed.hasMore)throw Error('Pipeline cleanup task lookup is incomplete');
        matches=(listed.tasks||[]).filter(task=>task.isSystemTask===true&&task.systemTaskKey===key);
      }
      if(matches.length>1)throw Error('Multiple Pipeline cleanup tasks require inspection');
      const objective='Run guarded maintenance on this original device only. Target at least 50 GB free disk (50,000,000,000 bytes). Use the aglit-computer-cleanup skill and existing supported worktree, committed-source and installed-generation collectors. Preserve serving and rollback installs, active providers, sessions, worktrees with dirty or unmerged work, recent checkouts, pinned generations, unknown owners and active build/deploy locks. Never access or relocate the physical host, reset OS permissions, purge user data, kill unrelated processes, or create recurring schedules. Measure guest disk, RAM, CPU/load and TCP sockets before and after. Record each removed and protected resource with its reason, observed free-space delta and remaining shortfall. A requested cleanup is not a completed cleanup; finish only after fresh capacity readback, or report the exact protected blockers.';
      const capacityObjective='Run this original device’s Pipeline cleanup workflow toward 50,000,000,000 free bytes. Preserve the original task/chat, native approvals, active source/work, serving and rollback installs. Do not create a schedule or run removed test/formatting tooling. '+cleanupGuidance+' Record verified deletions, protected items and actual net free-byte change.';
      const buildObjective='Delete all disposable build scratch, compiled outputs and caches on this original device, preserving source edits, serving and rollback installs, active/unknown owners, credentials and native approvals. Use the existing Pipeline task/chat; do not create schedules or run removed test/formatting tooling. '+cleanupGuidance+' Record each verified deletion and protected resource with actual before/after disk capacity. Report remaining blockers; a queued task or completed model turn is not proof of deletion.';
      const runObjective=input.buildsOnly?buildObjective:capacityObjective;
      let task=matches[0];
      if(!task){
        const created=await tool({action:'create',status:'active',name:'Pipeline Device Cleanup',description:'Manual Pipeline maintenance for device '+input.deviceId,source:'system',isSystemTask:true,systemTaskKey:key,complexity:'low',priority:'p2',trigger:[],sequence:{tool:{id:'pipeline-device-cleanup',type:'call-tool',label:'Clean this device',config:{toolId:'p1_chat',employeeId:maintenanceScope.employeeId,arguments:{action:'send_message',message:objective,create_session_id:'{{workflow.sessionId}}'},metadata:{taskExecution:{autoApproveTools:false}}}}}});
        task=created.task;
      }
      if(!task?.id||! /^[A-Za-z0-9._-]{1,128}$/.test(task.id))throw Error('Pipeline cleanup task is unavailable');
      task=(await tool({action:'get',taskId:task.id})).task;
      if(!task||task.status!=='active'||task.isSystemTask!==true||task.systemTaskKey!==key||!Array.isArray(task.trigger)||task.trigger.length||task.chatTarget?.deviceId!==input.deviceId)throw Error('Pipeline cleanup task is paused, changed or outside this device');
      const graph=task.sequence,node=graph?.tool,cfg=node?.config,args=cfg?.arguments;
      if(cfg?.employeeId==='root-agent'&&!journalTasks.has(task.id))throw Error('Original legacy maintenance journal required');
      if(!graph||Object.keys(graph).some(k=>k!=='tool')||node?.id!=='pipeline-device-cleanup'||node.type!=='call-tool'||cfg?.toolId!=='p1_chat'||![maintenanceScope.employeeId,'root-agent'].includes(cfg.employeeId)||task.chatTarget?.employeeId!==cfg.employeeId||Object.keys(cfg).some(k=>!['toolId','employeeId','arguments','metadata'].includes(k))||!args||Object.keys(args).some(k=>!['action','message','create_session_id'].includes(k))||args.action!=='send_message'||args.message!==objective||args.create_session_id!=='{{workflow.sessionId}}'||typeof cfg.metadata?.taskExecution?.autoApproveTools!=='boolean'||Object.keys(cfg.metadata).some(k=>k!=='taskExecution')||Object.keys(cfg.metadata.taskExecution).some(k=>k!=='autoApproveTools'))throw Error('Pipeline cleanup task no longer matches the guarded workflow');
      if(task.latestRunStatus==='paused')throw Error('Existing cleanup run is paused; preserve it');
      // Reuse a verified Pipeline-owned in-flight run instead of launching a duplicate.
      const entries=fs.readdirSync(root);if(entries.length>100)throw Error('Maintenance receipt lookup is incomplete');
      const priorRuns=[];
      for(const name of entries.filter(n=>/^[A-Za-z0-9._-]{1,128}\.json$/.test(n)&&n!==input.jobId+'.json')){
        const filename=path.join(root,name),stat=fs.lstatSync(filename);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>65536)continue;
        const prior=JSON.parse(fs.readFileSync(filename,'utf8')),receipt=prior.receipt;
        if(prior.deviceId===input.deviceId&&name===prior.jobId+'.json'&&receipt?.deviceId===input.deviceId&&receipt.state==='requested'&&receipt.minimumFreeBytes===50e9&&receipt.taskId===task.id&&/^[A-Za-z0-9._-]{1,128}$/.test(receipt.runId)&&Number.isSafeInteger(receipt.requestedAt))priorRuns.push({jobId:prior.jobId,receipt});
      }
      // The scheduler can retain an original run whose Pipeline request never
      // wrote a receipt. Resolve it through the authorized task API, not IDs or
      // a new cleanup task. An ambiguous, paused or live provider stays protected.
      if(task.latestRunStatus==='running'){
        const listed=await tool({action:'list_runs',taskId:task.id}),runs=listed.runs;
        if(listed.taskId!==task.id||!Array.isArray(runs)||runs.length>100||runs.some(run=>run?.taskId!==task.id||! /^[A-Za-z0-9._-]{1,128}$/.test(run.id))||new Set(runs.map(run=>run.id)).size!==runs.length)throw Error('Existing cleanup owner is unconfirmed; preserve it');
        const open=runs.filter(run=>!['completed','succeeded','failed','cancelled','canceled'].includes(run.status));
        if(open.length!==1||open[0].status!=='running'||open[0].chatSessionId!==task.chatTarget.sessionId||task.latestRunId&&task.latestRunId!==open[0].id)throw Error('Existing cleanup owner is unconfirmed; preserve it');
        const current=open[0];
        if(!priorRuns.some(prior=>prior.receipt.runId===current.id)){
          const startedAt=Date.parse(current.startedAt);
          if(!Number.isSafeInteger(startedAt)||startedAt<0||startedAt>Date.now()+120000)throw Error('Existing cleanup owner is unconfirmed; preserve it');
          priorRuns.unshift({reconciled:true,receipt:{deviceId:input.deviceId,taskId:task.id,runId:current.id,sessionId:current.chatSessionId,requestedAt:Date.now(),state:'requested',minimumFreeBytes:50e9}});
        }
      }
      priorRuns.sort((a,b)=>b.receipt.requestedAt-a.receipt.requestedAt);
      for(const prior of priorRuns.slice(0,3)){
        if(task.latestRunId&&task.latestRunId!==prior.receipt.runId)continue;
        const value=await tool({action:'get_run',taskId:task.id,runId:prior.receipt.runId});
        if(value.taskId!==task.id||value.run?.id!==prior.receipt.runId||value.run.taskId!==task.id)throw Error('Existing cleanup run binding changed');
        if(value.run.status==='paused')throw Error('Existing cleanup run is paused; preserve it');
        const durable=value.durable_state;
        if(prior.reconciled){
          const observedAt=Date.parse(value.activity?.observed_at);
          if(!Number.isSafeInteger(observedAt)||observedAt>Date.now()+120000||Date.now()-observedAt>120000||value.activity?.provider_owner_present!==false||durable?.status!=='running'||durable.wait_reason!==null||durable.wait_condition!==null)throw Error('Existing cleanup owner is unconfirmed; preserve it');
        }
        // A null wait reason does not distinguish a completed provider turn
        // from an explicit user pause. Cleanup never resumes a paused durable
        // run, including a standalone builds-only request. Native resume remains
        // the explicit lifecycle operation. Preserve every reported blocker too.
        if(value.run.status==='running'&&durable?.status==='running'&&value.activity?.status==='available'&&!value.activity?.blocker){
          {
            const sessionId=prior.receipt.sessionId;
            if(!sessionId)throw Error('Existing cleanup session is unavailable; preserve the run');
            if(sessionId!==task.chatTarget.sessionId||value.activity?.session_id!==sessionId)throw Error('Existing cleanup session binding changed');
            // Continuation preserves this session's existing approval policy.
            // A cleanup request is not permission to approve every future tool.
            const refreshed=(await tool({action:'get',taskId:task.id})).task;
            if(refreshed?.id!==task.id||refreshed.status!=='active'||refreshed.latestRunStatus!=='running'||refreshed.isSystemTask!==true||refreshed.systemTaskKey!==key||JSON.stringify(refreshed.chatTarget)!==JSON.stringify(task.chatTarget)||JSON.stringify(refreshed.sequence)!==JSON.stringify(task.sequence)||JSON.stringify(refreshed.trigger)!==JSON.stringify(task.trigger)||refreshed.latestRunId&&refreshed.latestRunId!==prior.receipt.runId)throw Error('Existing cleanup owner is unconfirmed; preserve it');
            writeJournal({deviceId:input.deviceId,jobId:input.jobId,taskId:task.id,runId:prior.receipt.runId,sessionId,phase:'continuing',reconciledOriginalRun:prior.reconciled===true,requestedAt:Date.now()});
            const continued=await tool({action:'continue',objective:runObjective,employee_instructions:runObjective,task_id:task.id,run_id:prior.receipt.runId,session_id:sessionId,send_follow_up:true,focus:false});
            if(continued.decision!=='continued'||continued.selectedTaskId!==task.id||continued.selectedChatSessionId!==sessionId||continued.followUpQueued!==true)throw Error('Build cleanup follow-up was not confirmed');
          }
          const metrics=await computerMetrics();const receipt={...prior.receipt,requestedAt:Date.now(),diskFreeBytesBefore:metrics.diskFreeBytes};
          writeJournal({deviceId:input.deviceId,jobId:input.jobId,taskId:task.id,scope:input.buildsOnly?'builds':'capacity',...(prior.jobId?{reusedFromJobId:prior.jobId}:{reconciledFromRunId:prior.receipt.runId}),receipt});return receipt;
        }
        if(!['completed','succeeded','failed','cancelled','canceled'].includes(value.run.status))throw Error('Existing cleanup owner is unconfirmed; preserve it');
      }
      if(['pending','queued','running','starting','waiting'].includes(task.latestRunStatus)||task.latestRunId&&!task.latestRunStatus)throw Error('Existing cleanup run is busy or unconfirmed');
      const metrics=await computerMetrics();
      writeJournal({deviceId:input.deviceId,jobId:input.jobId,taskId:task.id,phase:'requesting',requestedAt:Date.now()});
      const launched=await tool({action:'run',taskId:task.id,triggerSource:'manual',arguments:{message:runObjective}});
      if(launched.taskId!==task.id||typeof launched.runId!=='string'||! /^[A-Za-z0-9._-]{1,128}$/.test(launched.runId)||launched.status!=='started')throw Error('Device cleanup task launch was not confirmed');
      const receipt={deviceId:input.deviceId,taskId:task.id,runId:launched.runId,...(launched.sessionId?{sessionId:launched.sessionId}:{}),requestedAt:Date.now(),state:'requested',diskFreeBytesBefore:metrics.diskFreeBytes,minimumFreeBytes:50e9};
      writeJournal({deviceId:input.deviceId,jobId:input.jobId,taskId:task.id,scope:input.buildsOnly?'builds':'capacity',receipt});
      return receipt;
    }finally{fs.closeSync(lockFd);fs.unlinkSync(lock);}
  }
  const before=await call('inventory');if(before.deviceId!==input.deviceId)throw Error('Guest device binding mismatch');
  if(input.action==='managed-runtime'){
    if(!/^[A-Za-z0-9._-]{1,128}$/.test(input.jobId||'')||!/^[a-f0-9]{40}$/.test(input.source||'')||!/^[a-f0-9]{64}$/.test(input.archiveSha256||'')||!/^[a-f0-9]{64}$/.test(input.baselineFingerprint||''))throw Error('Invalid runtime artifact identity');
    const status=await call('status'),state=status.supervisor,active=state?.generations?.[before.activeGenerationId];
    if(state?.capabilities?.runtimeReleaseVersion!==1||state.activeGenerationId!==before.activeGenerationId||state.process?.pid!==before.supervisorPid||!active?.appPath||before.operationState!=='idle'||before.untrackedRuntimeCount!==0)throw Error('An enrolled idle native shell is required');
    const nativeRoot=process.platform==='darwin'?path.join(active.appPath,'Contents/Resources/app.asar.unpacked'):path.join(active.appPath,'resources/app.asar.unpacked');
    const info=JSON.parse(fs.readFileSync(path.join(nativeRoot,'dist-electron/desktop-app/build-info.json'),'utf8'));
    if(info.fingerprint!==input.baselineFingerprint||!info.runtimeReleaseKeyId)throw Error('Installed native baseline differs from runtime artifact');
    const incoming=path.join(userData,'deploy','pipeline-incoming'),archive=path.join(incoming,input.jobId+'.runtime.gz');
    if(process.platform!=='win32'){
      for(const dir of [path.join(userData,'deploy'),incoming]){if(!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.mode&0o077)throw Error('Private runtime staging required');}
      if(fs.existsSync(archive))throw Error('Runtime incoming artifact already exists; preserve it');
      if(input.localArchive!==undefined){
        if(!path.isAbsolute(input.localArchive))throw Error('Invalid local runtime artifact');
        const source=fs.lstatSync(input.localArchive);
        if(!source.isFile()||source.isSymbolicLink()||source.size>128*1024*1024)throw Error('Invalid local runtime artifact');
        fs.copyFileSync(input.localArchive,archive,fs.constants.COPYFILE_EXCL);fs.chmodSync(archive,0o600);
      }else{
      const fd=fs.openSync(archive,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
      let bytes=0;const hash=crypto.createHash('sha256');
      try{for await(const chunk of process.stdin){bytes+=chunk.length;if(bytes>128*1024*1024)throw Error('Runtime transfer exceeds limit');hash.update(chunk);let offset=0;while(offset<chunk.length)offset+=fs.writeSync(fd,chunk,offset,chunk.length-offset);}fs.fsyncSync(fd);if(!bytes||hash.digest('hex')!==input.archiveSha256)throw Error('Runtime transfer checksum mismatch');}finally{fs.closeSync(fd);}
    }
    }
    const stat=fs.lstatSync(archive);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>128*1024*1024||crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex')!==input.archiveSha256)throw Error('Runtime archive checksum mismatch');
    const generationId='pipeline-'+input.jobId;
    await call('prepare',{appPath:active.appPath,generationId,runtimeArchivePath:archive,expectedActiveGenerationId:before.activeGenerationId});
    await call('promote',{appPath:active.appPath,generationId,phase:'activate',completion:'serving',expectedActiveGenerationId:before.activeGenerationId});
    const after=await call('inventory');
    if(after.deviceId!==input.deviceId||after.supervisorPid!==before.supervisorPid||after.activeGenerationId!==generationId||!after.generations.some(g=>g.id===generationId&&g.live&&g.gitCommit===input.source))throw Error('Runtime activation was not verified');
    after.computerMetrics=await computerMetrics();after.health=await deviceHealth();return after;
  }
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
        ?execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command','Get-CimInstance Win32_Process | Select-Object -ExpandProperty CommandLine'],{encoding:'utf8',timeout:10000,maxBuffer:2000000})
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
  if(result.operationState==='idle'||result.deploymentOperationState==='idle'){
    const local=localOperationState();
    if(local==='active'){result.operationState='active';if(result.deploymentOperationState!==undefined)result.deploymentOperationState='active';}
    if(local==='unknown'){delete result.operationState;delete result.deploymentOperationState;delete result.operationEvidence;}
  }
  result.computerMetrics=await computerMetrics();
  const health=await deviceHealth();
  if(!health.supervisorReachable||health.supervisorPid===result.supervisorPid&&health.activeGenerationId===result.activeGenerationId)result.health=health;
  // Emit only the schema-backed inventory, never SDK config or local paths.
  return result;
}
module.exports={control};
