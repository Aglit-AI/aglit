/** Trusted service source, never model JavaScript. The protected resolver admits
 * the original VM, publisher, owner and native helper before pressing exact consent. */
export const nativeCaptureConsentLauncherSource = String.raw`
const {spawn}=require('node:child_process');
const {userInfo}=require('node:os');
const helper='/Library/Application Support/Aglit AI/managed/native-capture-consent.py';
const child=spawn('/usr/bin/python3',['-I','-B',helper,'--watch-native-capture-prompts','--max-wait-seconds','35'],{
 env:{HOME:userInfo().homedir,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},stdio:['ignore','inherit','inherit']});
let complete=false,ready=false,sent=false,buffer='';
const finish=()=>{if(complete&&ready&&!sent&&child.pid){sent=true;try{child.kill('SIGUSR1')}catch{}}};
// Python's readiness is intercepted by a pipe in the parent, so this bridge
// forwards completion only after the parent has observed that exact record.
process.stdin.setEncoding('utf8');process.stdin.on('data',bytes=>{
 buffer+=bytes;if(buffer.length>32){child.kill('SIGTERM');return}
 if(buffer==='complete\n'){complete=true;ready=true;finish()}
 else if(!'complete\n'.startsWith(buffer))child.kill('SIGTERM');
});
process.stdin.on('end',()=>{if(!complete)child.kill('SIGTERM')});
for(const signal of ['SIGTERM','SIGHUP','SIGINT'])process.on(signal,()=>child.kill('SIGTERM'));
child.once('error',()=>{process.exitCode=1;process.stdin.destroy()});
child.once('close',(code)=>{process.exitCode=code===0?0:1;process.stdin.destroy()});
`;

const nativeCaptureConsentImplementation = String.raw`
let aglitConsentCurrent;
function aglitConsentProtected(file,uid,directory) {
 const st=aglitConsentFs.lstatSync(file);
 if(st.isSymbolicLink()||st.uid!==uid||(st.mode&0o022)||
   (directory?!st.isDirectory():!st.isFile())||aglitConsentFs.realpathSync(file)!==file)
  throw new Error('Native capture consent launcher is not protected.');
}
function aglitConsentStart() {
 const home=aglitConsentUser().homedir,uid=process.getuid();
 const root=aglitConsentJoin(home,'Library/Application Support/Aglit Customer Guest');
 // A CLI-installed mini computer has no packaged baseline: its resolver runs beneath the installed
 // runtime's signed Node, which Host setup admits for Accessibility by code requirement.
 const packaged=aglitConsentJoin(root,'Aglit AI.app');
 // The CLI moves its runtime on every update; its private installation record names the current one.
 const installed=()=>{
  const record=aglitConsentJoin(root,'cli-installation/installation.json'),tail='/Aglit AI.app/Contents/MacOS/Aglit AI';
  const st=aglitConsentFs.lstatSync(record);
  if(!st.isFile()||st.uid!==uid||(st.mode&0o077)||st.size>65536)throw new Error('Native capture consent launcher is not protected.');
  const executable=JSON.parse(aglitConsentFs.readFileSync(record,'utf8')).executable;
  if(typeof executable!=='string'||!executable.startsWith(aglitConsentJoin(root,'cli-installation')+'/')||!executable.endsWith(tail)||
    aglitConsentFs.realpathSync(executable)!==executable)throw new Error('Native capture consent launcher is not protected.');
  return executable.slice(0,-'/Contents/MacOS/Aglit AI'.length);
 };
 const node=aglitConsentJoin(aglitConsentFs.existsSync(packaged)?packaged:installed(),
  'Contents/Resources/app.asar.unpacked/dist-electron/runtime/node');
 const helper='/Library/Application Support/Aglit AI/managed/native-capture-consent.py';
 for(const file of ['/Library','/Library/Application Support','/Library/Application Support/Aglit AI',aglitConsentDirname(helper)])
  aglitConsentProtected(file,0,true);
 aglitConsentProtected(helper,0,false);aglitConsentProtected(node,uid,false);
 let child,ready=false,closing=false,finished=false,refs=0,output='',stderr='',failure;
 let readyResolve,doneResolve;
 const readyPromise=new Promise(resolve=>{readyResolve=resolve});
 const done=new Promise(resolve=>{doneResolve=resolve});
 let deadline,killTimer,readyTimer;
 const kill=signal=>{if(child?.pid&&!finished)try{process.kill(-child.pid,signal)}catch(error){if(error?.code!=='ESRCH')failure??='cleanup-failed'}};
 const stop=()=>{if(!closing)closing=true;kill('SIGTERM');killTimer??=setTimeout(()=>kill('SIGKILL'),2000)};
 const finish=(code)=>{
  if(finished)return;finished=true;clearTimeout(deadline);clearTimeout(killTimer);clearTimeout(readyTimer);
  readyResolve(false);let value;try{value=JSON.parse(output)}catch{}
  // Native helper stderr remains private. Match only authored, fixed failures
  // and its closed observation events; never replay AX text or traceback data.
  const known=[
   ['Existing customer native Accessibility consent required','admission','accessibility-denied'],
   ['Native customer hardware proof denied','admission','hardware-model-denied'],
   ['Native customer hardware proof unavailable','admission','hardware-model-unavailable'],
   ['Native customer hardware proof malformed','admission','hardware-model-malformed'],
   ['Native customer consent prompt is not focused','focus','focus-required'],
   ['Complete native consent observation required','observation','observation-incomplete'],
   ['Complete native consent closure observation required','closure','closure-observation-incomplete'],
   ['Native customer consent closure not observed','closure','closure-unconfirmed'],
   ['Native customer consent outcome uncertain','action','press-unconfirmed'],
   ['Observed native consent action required','action','action-unavailable'],
   ['Unambiguous native consent required','observation','ambiguous-prompt'],
   ['Original customer notification process required','admission','notification-owner-rejected'],
   ['Original Apple notification image required','admission','notification-image-rejected'],
   ['Native customer notification unavailable','observation','notification-unavailable'],
   ['Original development permission scope changed','admission','development-identity-rejected'],
   ['Original customer bootstrap lifecycle changed','admission','owner-changed'],
   ['subprocess.CalledProcessError','admission','native-command-rejected'],
   ['subprocess.TimeoutExpired','admission','native-command-timeout'],
  ].find(row=>stderr.includes(row[0]));
  let observationPhase;
  for(const line of stderr.split('\n'))try{const event=JSON.parse(line);
   if(event?.kind==='aglit-customer-consent-observation-v1'&&['focus','closure'].includes(event.phase))observationPhase=event.phase;
  }catch{}
  const admission=/bootstrap launcher|installed customer launcher/.test(stderr)?'launcher-denied':/PermissionError|Operation not permitted|permission denied/i.test(stderr)?'privacy-denied':/enrollment|ownership/.test(stderr)?'owner-denied':/SyntaxError|ReferenceError|TypeError|ERR_/.test(stderr)?'launcher-error':undefined;
  const rejectedCommand=stderr.split('\n').reverse().find(line=>line.includes('subprocess.CalledProcessError:'));
  const nativeCommand=rejectedCommand?(rejectedCommand.includes('/usr/bin/codesign')?
   rejectedCommand.includes("'--verify'")?'codesign-verify':rejectedCommand.includes("'-dr'")?'codesign-requirement':'codesign-details':
   rejectedCommand.includes('/usr/bin/csreq')?'csreq':rejectedCommand.includes('/bin/ps')?'process-parent':
   rejectedCommand.includes('/usr/sbin/sysctl')?'kernel-model':'other'):undefined;
  const commandTarget=rejectedCommand?(rejectedCommand.includes('UserNotificationCenter.app')?'notification':
   rejectedCommand.includes('screen-capture-helper.app')?'capture-helper':rejectedCommand.includes('Codex Computer Use.app')?'vendor-capture':
   rejectedCommand.includes('Electron Helper (Renderer).app')?'development-renderer':rejectedCommand.includes('Aglit AI (Dev).app')?'development-desktop':
   rejectedCommand.includes('dist-electron/runtime/node')?'original-node':rejectedCommand.includes('Aglit AI.app')?'original-desktop':
   rejectedCommand.includes('ChatGPT.app')||rejectedCommand.includes('Codex.app')?'vendor-app':'other'):undefined;
  const reason=known?.[2]??admission??failure??'verification-failed';
  const phase=known?.[1]??observationPhase??(admission?'admission':failure?.includes('readiness')?'readiness':'completion');
  const result=!failure&&code===0&&value?.success===true&&value.status==='completed'&&
   Number.isSafeInteger(value.allowedCaptureDialogs)&&value.allowedCaptureDialogs>=0&&value.allowedCaptureDialogs<=16
    ?{status:'completed',allowedCaptureDialogs:value.allowedCaptureDialogs}:{status:'failed',phase,reason,...(nativeCommand?{nativeCommand,commandTarget}:{}),exitCode:Number.isInteger(code)&&code>=0&&code<=255?code:null};
  if(result.status==='failed')try{process.stderr.write(JSON.stringify({kind:'aglit-native-capture-consent-failure-v1',phase:result.phase,reason:result.reason,...(nativeCommand?{nativeCommand,commandTarget}:{}),exitCode:result.exitCode})+'\n')}catch{}
  doneResolve(result);
 };
 try {
  child=aglitConsentSpawn(node,['-e',AGLIT_CONSENT_LAUNCHER],{
   env:{HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},stdio:'pipe',detached:true,windowsHide:true});
  child.stdout.on('data',bytes=>{output+=bytes;if(output.length>16384){failure='oversized-response';stop()}});
  child.stderr.on('data',bytes=>{
   stderr+=bytes;if(stderr.length>4096){failure='invalid-readiness';stop();return}
   if(ready)return;
   let end;while((end=stderr.indexOf('\n'))>=0){const line=stderr.slice(0,end);stderr=stderr.slice(end+1);
    try{const event=JSON.parse(line);if(Object.keys(event).join(',')==='kind'&&event.kind==='aglit-native-capture-watch-ready-v1'){
     ready=true;clearTimeout(readyTimer);readyResolve(true);
    }}catch{}
   }
  });
  child.stdin.on('error',()=>{failure='completion-failed';stop()});
  child.once('error',()=>{failure='launcher-failed'});child.once('close',finish);
  readyTimer=setTimeout(()=>{failure='readiness-timeout';readyResolve(false);stop()},5000);
  deadline=setTimeout(()=>{failure='deadline';stop()},38000);
 }catch{failure='launcher-failed';finish(1)}
 return {done,ready:readyPromise,get closing(){return closing||finished},
  acquire(){refs++},async release(cancel=false){
   if(--refs===0&&!finished&&!closing){closing=true;try{if(ready&&!cancel)child.stdin.end('complete\n');else stop()}catch{failure='completion-failed';stop()}}
   return done;
  }};
}
async function aglitAcquireNativeCaptureConsent() {
 let watch,ready=false;
 try {
  for(;;){
   if(aglitConsentCurrent?.closing){const closing=aglitConsentCurrent;await closing.done;if(aglitConsentCurrent===closing)aglitConsentCurrent=undefined;continue}
   watch=aglitConsentCurrent??=aglitConsentStart();watch.acquire();break;
  }
  ready=await watch.ready;
 }catch{} // Consent observation never changes a vendor result or native error.
 let released;
 const release=cancel=>released??=watch?watch.release(cancel):Promise.resolve({status:'failed',reason:'launcher-unavailable'});
 return {ready,done:watch?.done??Promise.resolve({status:'failed',reason:'launcher-unavailable'}),
  complete:()=>release(false),stop:()=>release(true)};
}
async function aglitWithNativeCaptureConsent(operation, observe) {
 const watch=await aglitAcquireNativeCaptureConsent();
 try { return await operation(); }
 finally {
  const result=await watch.complete();
  try{observe?.(result)}catch{}
  try{const stamp=globalThis.nodeRepl?.setResponseMeta?.({'aglit/managedNativeCaptureConsent':result});stamp?.catch?.(()=>{})}catch{}
 }
}
`;

export const nativeCaptureConsentSource = String.raw`
import * as aglitConsentFs from 'node:fs';
import {join as aglitConsentJoin,dirname as aglitConsentDirname} from 'node:path';
import {userInfo as aglitConsentUser} from 'node:os';
import {spawn as aglitConsentSpawn} from 'node:child_process';
${nativeCaptureConsentImplementation}`;

export type NativeCaptureConsentWatch = {
  ready: boolean;
  done: Promise<{ status: string; reason?: string; allowedCaptureDialogs?: number }>;
  complete: () => Promise<{ status: string; reason?: string; allowedCaptureDialogs?: number }>;
  stop: () => Promise<{ status: string; reason?: string; allowedCaptureDialogs?: number }>;
};
/** Main-process counterpart of the exact trusted Sky decorator. Only the fixed
 * authored implementation is compiled; no caller or renderer code enters it. */
export function createNativeCaptureConsentRuntime(): { acquire: () => Promise<NativeCaptureConsentWatch> } {
  const { compileFunction } = require('node:vm');
  const implementation = nativeCaptureConsentImplementation.replace('AGLIT_CONSENT_LAUNCHER',
    JSON.stringify(nativeCaptureConsentLauncherSource));
  const factory = compileFunction(implementation + '\nreturn {acquire:aglitAcquireNativeCaptureConsent};',
    ['aglitConsentFs','aglitConsentJoin','aglitConsentDirname','aglitConsentUser','aglitConsentSpawn']);
  const paths = require('node:path');
  return factory(require('node:fs'), paths.join, paths.dirname, require('node:os').userInfo,
    require('node:child_process').spawn);
}

/** Only backend-admitted customer wrappers embed this fixed launcher source. */
export function customerNativeCaptureConsentSource(): string {
  return nativeCaptureConsentSource.replace('AGLIT_CONSENT_LAUNCHER', JSON.stringify(nativeCaptureConsentLauncherSource));
}
