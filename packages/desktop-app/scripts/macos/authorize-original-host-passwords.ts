/** Owner-only stdin handoff to the existing original signed desktop process. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {callLocalSdkIpc,closeLocalSdkIpcConnections} from '../../../sdk/src/ipc-client';

let input:Buffer|undefined;let pipe:string|undefined;let descriptor:number|undefined;let stage='owner-config';
(async()=>{
 try{
  if(process.platform!=='darwin'||!['--respond','--inspect','--focus-probe','--window-focus-probe'].includes(process.argv.slice(2).join(' ')))throw Error('Explicit native host handoff required');
  const config=process.env.AGLIT_SDK_IPC_CONFIG_PATH;
  if(!config||!path.isAbsolute(config))throw Error('Original native SDK configuration required');
  const directory=fs.realpathSync(path.dirname(config)),owner=fs.statSync(directory);
  if(owner.uid!==process.getuid?.()||(owner.mode&0o077)!==0)throw Error('Owner-private IPC directory required');
  const identity=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:3000});
  const hardware_uuid=/"IOPlatformUUID" = "([A-F0-9-]{36})"/.exec(identity)?.[1];
  if(!hardware_uuid)throw Error('Original hardware identity required');
  if(['--inspect','--focus-probe','--window-focus-probe'].includes(process.argv[2])){
    stage=process.argv[2]==='--focus-probe'?'native-field-focus-probe':process.argv[2]==='--window-focus-probe'?'native-window-focus-probe':'native-readonly-preflight';
    const result=await callLocalSdkIpc({method:'POST',path:'/computer-use/control',body:{action:process.argv[2]==='--focus-probe'?'owner-passwords-focus-probe':process.argv[2]==='--window-focus-probe'?'owner-passwords-window-focus':'owner-passwords-bootstrap-preflight',username:os.userInfo().username,hardware_uuid}},{configPath:config,timeoutMs:20000}) as {status?:unknown;capabilityVersion?:unknown;guardedNativeInputReady?:unknown;readiness?:unknown;readinessDiagnostic?:unknown;readinessProbeVersion?:unknown;nativeStage?:unknown;observationDiagnostic?:unknown;passwordWindowCount?:unknown;observations?:unknown;focusClickAttempted?:unknown;responseStage?:unknown;focusAdmission?:unknown};
    if(typeof result.status!=='string'||!/^[a-z_]+$/.test(result.status))throw Error('Invalid native preflight');
    const readiness:Record<string,boolean|null>={};
    if(result.readiness&&typeof result.readiness==='object'&&!Array.isArray(result.readiness)){
      for(const key of ['frontmostProcessMatches','focusedWindowMatches','secureFieldSystemFocused','secureFieldWindowMatches','secureFieldHasValue']){
        const value=(result.readiness as Record<string,unknown>)[key];
        if(typeof value==='boolean'||value===null)readiness[key]=value;
      }
    }
    const observations:Array<Record<string,unknown>>=[];
    if(Array.isArray(result.observations))for(const item of result.observations.slice(0,4)){
      if(!item||typeof item!=='object')continue;
      const record:Record<string,unknown>={};
      for(const key of ['windowId','pid'])if(Number.isSafeInteger(item[key])&&item[key]>0)record[key]=item[key];
      if(typeof item.success==='boolean')record.success=item.success;
      for(const key of ['diagnostic','readinessDiagnostic'])if(typeof item[key]==='string'&&['permission','script-syntax','bridge-type','native-binding','timeout','native-target-unavailable','native-observation-unavailable','native-focus-binding','native-focus-unavailable'].includes(item[key]))record[key]=item[key];
      const focus:Record<string,boolean|null>={};
      if(item.readiness&&typeof item.readiness==='object')for(const key of ['frontmostProcessMatches','focusedWindowMatches','secureFieldSystemFocused','secureFieldWindowMatches','secureFieldHasValue'])if(typeof item.readiness[key]==='boolean'||item.readiness[key]===null)focus[key]=item.readiness[key];
      record.readiness=focus;observations.push(record);
    }
    const focusAdmission=result.focusAdmission&&typeof result.focusAdmission==='object'?result.focusAdmission as Record<string,unknown>:{};
    const focusAdmissionSafe={verifierVersion:typeof focusAdmission.verifierVersion==='number'&&[1,2,3].includes(focusAdmission.verifierVersion)?focusAdmission.verifierVersion:undefined,focused:typeof focusAdmission.focused==='boolean'?focusAdmission.focused:undefined,phase:typeof focusAdmission.phase==='string'&&['identity','window_lookup','exact_window','raise','activate','verify_focused_window','native_unavailable'].includes(focusAdmission.phase)?focusAdmission.phase:undefined};
    process.stdout.write(JSON.stringify({status:result.status,focusAdmission:focusAdmissionSafe,focusClickAttempted:typeof result.focusClickAttempted==='boolean'?result.focusClickAttempted:undefined,responseStage:typeof result.responseStage==='string'&&['prepare','window-focus','field-click','confirmation'].includes(result.responseStage)?result.responseStage:undefined,passwordWindowCount:Number.isInteger(result.passwordWindowCount)?result.passwordWindowCount:undefined,observations,readinessProbeVersion:result.readinessProbeVersion===1?1:undefined,nativeStage:typeof result.nativeStage==='string'&&['inventory','observation','capture','recheck'].includes(result.nativeStage)?result.nativeStage:undefined,observationDiagnostic:typeof result.observationDiagnostic==='string'&&['permission','script-syntax','bridge-type','native-binding','timeout','native-target-unavailable','native-observation-unavailable'].includes(result.observationDiagnostic)?result.observationDiagnostic:undefined,capabilityVersion:result.capabilityVersion===1?1:undefined,guardedNativeInputReady:result.guardedNativeInputReady===true,readiness,readinessDiagnostic:typeof result.readinessDiagnostic==='string'&&['native-focus-binding','native-focus-unavailable','native-focus-app-frontmost'].includes(result.readinessDiagnostic)?result.readinessDiagnostic:undefined,credentialConsumed:false})+'\n');return;
  }
  stage='protected-stdin';
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of process.stdin){const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=bytes.length;if(size>2048)throw Error('Bounded credential required');chunks.push(bytes);}
  input=Buffer.concat(chunks);for(const chunk of chunks)chunk.fill(0);
  if(!input.length||input.length>2048)throw Error('Protected stdin required');
  pipe=path.join(directory,'owner-passwords-'+randomUUID()+'.fifo');
  execFileSync('/usr/bin/mkfifo',['-m','600',pipe],{timeout:3000,stdio:'ignore'});
  descriptor=fs.openSync(pipe,fs.constants.O_RDWR|fs.constants.O_NONBLOCK|fs.constants.O_NOFOLLOW);
  fs.writeSync(descriptor,input);input.fill(0);
  const result=await callLocalSdkIpc({method:'POST',path:'/computer-use/control',body:{action:'owner-passwords-bootstrap',pipe:path.basename(pipe),username:os.userInfo().username,hardware_uuid}},{configPath:config,timeoutMs:35000});
  // Closed native handler returns only status booleans; never echo arbitrary IPC errors.
  const value=result as Record<string,unknown>;
  if(typeof value.status!=='string'||!/^[a-z_]+$/.test(value.status))throw Error('Invalid native response');
  const publicResult:Record<string,unknown>={status:value.status,credentialConsumed:typeof value.credentialConsumed==='boolean'?value.credentialConsumed:null};
  if(typeof value.responseStage==='string'&&['prepare','credential-lookup','window-focus','field-click','credential-input','post-input-recheck','submit','confirmation'].includes(value.responseStage))publicResult.responseStage=value.responseStage;
  for(const key of ['credentialInputAttempted','submissionAttempted'])if(typeof value[key]==='boolean')publicResult[key]=value[key];
  if(typeof value.inputSubmitted==='boolean'||value.inputSubmitted===null)publicResult.inputSubmitted=value.inputSubmitted;
  if(typeof value.nativeErrorCategory==='string'&&['target-not-ready','permission','native-unavailable','native-rejected'].includes(value.nativeErrorCategory))publicResult.nativeErrorCategory=value.nativeErrorCategory;
  process.stdout.write(JSON.stringify(publicResult)+'\n');
  if(value.status!=='responded')process.exitCode=1;
 }catch(error){
  const message=error instanceof Error?error.message:String(error);
  const category=/handshake|invalid.*token|unauthorized|generation|profile/i.test(message)?'native-handshake':
    /ECONN|connect|ENOENT|not found/i.test(message)?'native-disconnected':
    /Original signed host/.test(message)?'original-host-not-admitted':
    /Unknown Computer Use/.test(message)?'private-control-unavailable':
    /Invalid native preflight/.test(message)?'invalid-native-preflight':
    /timed out|timeout/i.test(message)?'native-timeout':
    /permission|accessibility/i.test(message)?'native-permission':
    /module|export|initialization|constructor|not a function|not defined/i.test(message)?'native-source-loading':
    /Unexpected token|Transform failed|SyntaxError/i.test(message)?'native-source-syntax':'native-unavailable';
  process.stdout.write(JSON.stringify({status:'protected_passwords_handoff_failed',stage,errorCategory:category,errorType:error instanceof Error&&['Error','TypeError','ReferenceError','SyntaxError','RangeError'].includes(error.name)?error.name:undefined,sourceMarkers:['MacOSDesktopAutomation','DesktopService','bootstrapOriginalHostPasswords','SystemPromptReadiness','readinessBindings','AXUIElement','getWindows','prepareSystemPromptInput','module','export','constructor','initialization','decorator','experimentalDecorators','Parameter','Unexpected token','Transform failed','SyntaxError','Expected'].filter(marker=>message.includes(marker)),sourceLocations:(message.match(/(?:original-host-passwords-bootstrap|desktop-system-prompt-controller|MacOSDesktopAutomation|computer-use-control|permission-manager|customer-native-automation-preparation|macos-webrtc-input-worker)\.(?:ts|tsx|js):[0-9]+(?::[0-9]+)?/g)||[]),credentialValuesLogged:false,retryAllowed:false})+'\n');process.exitCode=1;
 }
 finally{input?.fill(0);if(descriptor!==undefined)fs.closeSync(descriptor);if(pipe){try{const current=fs.lstatSync(pipe);if(current.isFIFO()&&current.uid===process.getuid?.())fs.unlinkSync(pipe);}catch{}}closeLocalSdkIpcConnections();}
})();
