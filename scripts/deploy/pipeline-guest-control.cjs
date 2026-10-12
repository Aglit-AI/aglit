'use strict';
// Executed on the registered guest over existing SSH. Credentials never leave it.
async function control(input) {
  if(!input||typeof input!=='object'||Array.isArray(input)||!['inventory','metrics','sanity','rollback','permission-reset','verify-legacy-controller'].includes(input.action)||!/^([a-f0-9]{16})$/.test(input.deviceId)||!/^([a-f0-9]{64})$/.test(input.fingerprint))throw Error('Invalid guest control input');
  const keys=['action','deviceId','fingerprint',...(input.action==='rollback'?['generationId','expectedActiveGenerationId','force']:input.action==='permission-reset'?['expectedActiveGenerationId']:[])];
  if(Object.keys(input).some(key=>!keys.includes(key)))throw Error('Unknown guest control input');
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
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
  if(input.action==='metrics')return {deviceId:input.deviceId,computerMetrics:await computerMetrics()};
  const sdk=JSON.parse(fs.readFileSync(path.join(userData,'ipc','sdk-ipc.json'),'utf8'));
  if(!sdk.token)throw Error('Guest SDK credential unavailable');
  const origin=new URL(sdk.httpBaseUrl||'http://127.0.0.1:49118');
  if(!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||origin.protocol!=='http:')throw Error('SDK control must remain loopback');
  const call=async(action,body)=>{
    const response=await fetch(new URL('/__aglit/deploy/'+action,origin),{method:body?'POST':'GET',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json','Connection':'close'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(body?180000:15000)});
    if(!response.ok)throw Error('Supervisor '+action+' failed: '+response.status);return response.json();
  };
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
  // Emit only the schema-backed inventory, never SDK config or local paths.
  return result;
}
module.exports={control};
