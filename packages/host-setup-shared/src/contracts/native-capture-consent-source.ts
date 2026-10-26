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


/** First setup only: verify a real private guest display frame and discard it.
 * This does not manufacture a Codex runtime or pre-trigger its future consent. */
export const customerGuestCapturePreflightSource = `
async function customerGuestCapturePreflight(root, assertOwner) {
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),crypto=require('node:crypto');
 const helper=path.join(root,'Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper.app');
 const executable=path.join(helper,'Contents/MacOS/screen-capture-helper');
 const check=cp.spawnSync('/usr/bin/codesign',['--verify','--deep','--strict','-R',
  '=identifier "ai.aglit.desktop.screen-capture-helper" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',helper],
  {stdio:'pipe',timeout:15000,env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
 if(check.error||check.status!==0)throw Error('Signed guest capture preflight unavailable');
 assertOwner();
 const source=${JSON.stringify(customerNativeCaptureConsentSource() + '\nexport {aglitWithNativeCaptureConsent as run};')};
 const consent=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 let receipt;
 await consent.run(async()=>new Promise((resolve,reject)=>{
  let child,finished=false,response,buffer='',failure,deadline,killTimer;
  const requestId=crypto.randomUUID();
  const stop=()=>{if(child?.pid)try{child.kill('SIGTERM')}catch{};killTimer??=setTimeout(()=>{try{child.kill('SIGKILL')}catch{}},2000)};
  const finish=code=>{if(finished)return;finished=true;clearTimeout(deadline);clearTimeout(killTimer);buffer='';
   if(failure||code!==0||!response)reject(Error('Guest display capture preflight unavailable'));else resolve();};
  try{
   child=cp.spawn(executable,[],{stdio:'pipe',env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
   child.stderr.on('data',()=>{});
   child.stdout.on('data',bytes=>{
    buffer+=bytes;if(buffer.length>524288){failure=true;stop();return}
    let end;while((end=buffer.indexOf('\\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
     try{let value=JSON.parse(line);if(value?.type==='ready')continue;
      if(response||value?.type!=='result'||value.requestId!==requestId||value.format!=='png'||value.width!==320||value.height!==180||
       Object.keys(value).some(key=>!['type','requestId','format','width','height','data','windowStatus'].includes(key))||
       typeof value.data!=='string'||value.data.length>524288||!/^([A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.data))throw Error();
      const image=Buffer.from(value.data,'base64');try{
       if(image.length<33||image.toString('base64')!==value.data||image.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||
        image.subarray(12,16).toString('ascii')!=='IHDR'||image.readUInt32BE(16)!==320||image.readUInt32BE(20)!==180)throw Error();
       response=true;
      }finally{image.fill(0);value=undefined}
     }catch{failure=true;stop()}
    }
   });
   child.once('error',()=>{failure=true});child.once('close',finish);
   child.stdin.on('error',()=>{failure=true;stop()});
   child.stdin.end(JSON.stringify({type:'capture',requestId,target:'display',width:320,height:180,timeoutMs:5000,keepAlive:false})+'\\n');
   deadline=setTimeout(()=>{failure=true;stop()},15000);
  }catch{failure=true;finish(1)}
 }),value=>{receipt=value});
 assertOwner();
 if(receipt?.status!=='completed')throw Error('Guest capture consent preflight unavailable');
 return {displayCaptureVerified:true};
}
`;
