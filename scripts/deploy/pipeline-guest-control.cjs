'use strict';
// Executed on the registered guest over existing SSH. Credentials never leave it.
async function control(input) {
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
  const userData=process.platform==='win32'?path.join(process.env.APPDATA,'Aglit AI'):path.join(os.homedir(),'Library','Application Support','Aglit AI');
  const der=crypto.createPublicKey(fs.readFileSync(path.join(userData,'app-rsa-key.pem'))).export({type:'spki',format:'der'});
  if(crypto.createHash('sha256').update(der).digest('hex')!==input.fingerprint)throw Error('Device identity mismatch');
  const sdk=JSON.parse(fs.readFileSync(path.join(userData,'ipc','sdk-ipc.json'),'utf8'));
  if(!sdk.token)throw Error('Guest SDK credential unavailable');
  const origin=new URL(sdk.httpBaseUrl||'http://127.0.0.1:49118');
  if(!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||origin.protocol!=='http:')throw Error('SDK control must remain loopback');
  const call=async(action,body)=>{
    const response=await fetch(new URL('/__aglit/deploy/'+action,origin),{method:body?'POST':'GET',headers:{'x-aglit-sdk-authorization':sdk.token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(body?180000:15000)});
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
  const result=input.action==='rollback'?await call('inventory'):before;
  if(result.deviceId!==input.deviceId)throw Error('Guest device binding changed');
  // Cross-check guest deployment processes as well as the supervisor's in-flight operations.
  // Legacy supervisors provide no quiescence receipt; do not manufacture an idle result.
  if(result.operationState==='idle'){
    try{
      const {execFileSync}=require('node:child_process');
      const commands=process.platform==='win32'
        ?execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command','Get-CimInstance Win32_Process | Select-Object -ExpandProperty CommandLine'],{encoding:'utf8',timeout:10000,maxBuffer:2000000})
        :execFileSync('/bin/ps',['-axo','args='],{encoding:'utf8',timeout:5000,maxBuffer:2000000});
      if(commands.split('\n').some(line=>/deploy(?:-remote|-managed)-(?:mac|windows)|packages[\\/]desktop-app[\\/]scripts[\\/]deploy\.js/.test(line)&&!line.includes('--build-only')))result.operationState='active';
    }catch{delete result.operationState;}
  }
  // Emit only the schema-backed inventory, never SDK config or local paths.
  return result;
}
module.exports={control};
