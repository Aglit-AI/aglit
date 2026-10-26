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

export const nativeCaptureConsentSource = String.raw`
import * as aglitConsentFs from 'node:fs';
import {join as aglitConsentJoin,dirname as aglitConsentDirname} from 'node:path';
import {userInfo as aglitConsentUser} from 'node:os';
import {spawn as aglitConsentSpawn} from 'node:child_process';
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
 const node=aglitConsentJoin(root,'Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node');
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
  const admission=/Existing customer native Accessibility consent required/.test(stderr)?'accessibility-denied':/bootstrap launcher|installed customer launcher/.test(stderr)?'launcher-denied':/PermissionError|Operation not permitted|permission denied/i.test(stderr)?'privacy-denied':/enrollment|ownership/.test(stderr)?'owner-denied':/SyntaxError|ReferenceError|TypeError|ERR_/.test(stderr)?'launcher-error':undefined;
  const reason=admission??failure??'verification-failed';
  const result=!failure&&code===0&&value?.success===true&&value.status==='completed'&&
   Number.isSafeInteger(value.allowedCaptureDialogs)&&value.allowedCaptureDialogs>=0&&value.allowedCaptureDialogs<=16
    ?{status:'completed',allowedCaptureDialogs:value.allowedCaptureDialogs}:{status:'failed',reason,exitCode:Number.isInteger(code)&&code>=0&&code<=255?code:null};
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
  acquire(){refs++},async release(){
   if(--refs===0&&!finished&&!closing){closing=true;try{if(ready)child.stdin.end('complete\n');else stop()}catch{failure='completion-failed';stop()}}
   return done;
  }};
}
async function aglitWithNativeCaptureConsent(operation, observe) {
 let watch;
 try {
  for(;;){
   if(aglitConsentCurrent?.closing){const closing=aglitConsentCurrent;await closing.done;if(aglitConsentCurrent===closing)aglitConsentCurrent=undefined;continue}
   watch=aglitConsentCurrent??=aglitConsentStart();watch.acquire();break;
  }
  await watch.ready;
 }catch{} // Consent observation never changes a vendor result or native error.
 try { return await operation(); }
 finally {
  let result={status:'failed',reason:'launcher-unavailable'};
  if(watch)result=await watch.release();
  try{observe?.(result)}catch{}
  try{const stamp=globalThis.nodeRepl?.setResponseMeta?.({'aglit/managedNativeCaptureConsent':result});stamp?.catch?.(()=>{})}catch{}
 }
}
`;

/** Only backend-admitted customer wrappers embed this fixed launcher source. */
export function customerNativeCaptureConsentSource(): string {
  return nativeCaptureConsentSource.replace('AGLIT_CONSENT_LAUNCHER', JSON.stringify(nativeCaptureConsentLauncherSource));
}
