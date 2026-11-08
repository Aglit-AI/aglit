/** Owner-only stdin handoff to the existing original signed desktop process. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {callLocalSdkIpc,closeLocalSdkIpcConnections} from '../../../sdk/src/ipc-client';

let input:Buffer|undefined;let pipe:string|undefined;let descriptor:number|undefined;
(async()=>{
 try{
  if(process.platform!=='darwin'||!['--respond','--inspect'].includes(process.argv.slice(2).join(' ')))throw Error('Explicit native host handoff required');
  const config=process.env.AGLIT_SDK_IPC_CONFIG_PATH;
  if(!config||!path.isAbsolute(config))throw Error('Original native SDK configuration required');
  const directory=fs.realpathSync(path.dirname(config)),owner=fs.statSync(directory);
  if(owner.uid!==process.getuid?.()||(owner.mode&0o077)!==0)throw Error('Owner-private IPC directory required');
  const identity=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8',timeout:3000});
  const hardware_uuid=/"IOPlatformUUID" = "([A-F0-9-]{36})"/.exec(identity)?.[1];
  if(!hardware_uuid)throw Error('Original hardware identity required');
  if(process.argv[2]==='--inspect'){
    const result=await callLocalSdkIpc({method:'POST',path:'/computer-use/control',body:{action:'owner-passwords-bootstrap-preflight',username:os.userInfo().username,hardware_uuid}},{configPath:config,timeoutMs:20000}) as {status?:unknown;capabilityVersion?:unknown;guardedNativeInputReady?:unknown;readiness?:unknown;readinessDiagnostic?:unknown;readinessProbeVersion?:unknown;nativeStage?:unknown;observationDiagnostic?:unknown};
    if(typeof result.status!=='string'||!/^[a-z_]+$/.test(result.status))throw Error('Invalid native preflight');
    const readiness:Record<string,boolean|null>={};
    if(result.readiness&&typeof result.readiness==='object'&&!Array.isArray(result.readiness)){
      for(const key of ['frontmostProcessMatches','focusedWindowMatches','secureFieldSystemFocused','secureFieldWindowMatches','secureFieldHasValue']){
        const value=(result.readiness as Record<string,unknown>)[key];
        if(typeof value==='boolean'||value===null)readiness[key]=value;
      }
    }
    process.stdout.write(JSON.stringify({status:result.status,readinessProbeVersion:result.readinessProbeVersion===1?1:undefined,nativeStage:typeof result.nativeStage==='string'&&['inventory','observation','capture','recheck'].includes(result.nativeStage)?result.nativeStage:undefined,observationDiagnostic:typeof result.observationDiagnostic==='string'&&['permission','script-syntax','bridge-type','native-binding','timeout','native-target-unavailable','native-observation-unavailable'].includes(result.observationDiagnostic)?result.observationDiagnostic:undefined,capabilityVersion:result.capabilityVersion===1?1:undefined,guardedNativeInputReady:result.guardedNativeInputReady===true,readiness,readinessDiagnostic:typeof result.readinessDiagnostic==='string'&&['native-focus-binding','native-focus-unavailable'].includes(result.readinessDiagnostic)?result.readinessDiagnostic:undefined,credentialConsumed:false})+'\n');return;
  }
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
 }catch{process.stdout.write(JSON.stringify({status:'protected_passwords_handoff_failed',credentialValuesLogged:false})+'\n');process.exitCode=1;}
 finally{input?.fill(0);if(descriptor!==undefined)fs.closeSync(descriptor);if(pipe){try{const current=fs.lstatSync(pipe);if(current.isFIFO()&&current.uid===process.getuid?.())fs.unlinkSync(pipe);}catch{}}closeLocalSdkIpcConnections();}
})();
