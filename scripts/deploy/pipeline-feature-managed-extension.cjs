'use strict';
// Called only after original SDK/socket/task authority admission. Native process
// paths come from that exact serving PID, never a configured alternate app.
async function probeManagedExtension(input,authority,inspect) {
 const {generation,root,path,crypto,assertEndpointFresh,assertSocketOwner}=authority;
 const blocked=()=>({state:'blocked',reason:'native-observation-unavailable',expectedTree:input.expectedExtensionTree,receipt:null});
 if(typeof input.expectedExtensionTree!=='string'||!/^[0-9a-f]{40}$/.test(input.expectedExtensionTree))throw Error('Frozen extension source tree unavailable');
 assertEndpointFresh();assertSocketOwner();
 try {
  const cp=require('node:child_process');
  const executable=process.platform==='win32'
   ?cp.execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop';$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$env:AGLIT_EXTENSION_PID);if(!$p){exit 1};[Console]::Out.Write($p.ExecutablePath)"],{env:{...process.env,AGLIT_EXTENSION_PID:String(generation.pid)},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true}).trim()
   :cp.execFileSync('/bin/ps',['-p',String(generation.pid),'-o','comm='],{encoding:'utf8',timeout:5000,maxBuffer:4096}).trim();
  if(!path.isAbsolute(executable)||/[\r\n\0]/.test(executable)||(process.platform==='win32'?!/\\Aglit AI\.exe$/i.test(executable):!executable.endsWith('/Contents/MacOS/Aglit AI')))return blocked();
  const resourcesPath=process.platform==='win32'?path.join(path.dirname(executable),'resources'):path.resolve(path.dirname(executable),'../Resources');
  const receipt=inspect({mode:'observation',resourcesPath,userDataPath:root,
   runtime:{deviceId:input.deviceId,generationId:generation.id,sourceCommit:generation.gitCommit,pid:generation.pid},expectedTree:input.expectedExtensionTree});
  assertEndpointFresh();assertSocketOwner();
  return {state:receipt.live.fileAccess&&receipt.live.userScriptsAvailable?'connected':'blocked',
   reason:receipt.live.fileAccess&&receipt.live.userScriptsAvailable?'none':'permission-unavailable',expectedTree:input.expectedExtensionTree,receipt};
 } catch { assertEndpointFresh();assertSocketOwner();return blocked(); }
}
module.exports={probeManagedExtension};
