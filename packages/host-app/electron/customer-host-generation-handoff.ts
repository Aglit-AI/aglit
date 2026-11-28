import fs from 'node:fs';
import { customerMiniComputerArgument, customerMiniComputerSchema } from '../../host-setup-shared/src/contracts/customer-mini-computers';
import path from 'node:path';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import type {App,Session} from 'electron';
import {parseFactoryJson} from './customer-mac-factory-contract';
import {restoreHostConsoleSession} from './customer-host-generation-session';
import {isPrivateCustomerProfile,customerHostNamespace} from '../../desktop-app/electron/customer-host-package';
import {CUSTOMER_PUBLIC_RELEASE_CHECK_FLAG,parseCustomerPublicReleaseCheck,type CustomerPublicReleaseCheck} from '../../host-setup-shared/src/contracts/customer-public-release-check';
import {hostGenerationDenied,parseHostGenerationSession,parseHostGenerationSessionRequest,parseHostGenerationTicket,parseHostGenerationReady,parseHostGenerationDecision,type HostGenerationTicket,type HostGenerationReady,type HostGenerationSession,type HostConsoleAccount} from './customer-host-generation-contract';
import {admitGeneration,commitGeneration,currentGeneration,generationCanonical,generationDirectoryFor,generationExecutable,generationProcess,generationPrivateRead,generationRead,generationResources} from './customer-host-generation-native';

const selector='--aglit-host-generation-standby=';
const prefix='AGLIT_HOST_GENERATION:';
const matches=(a:string,b:string)=>{const left=Buffer.from(a),right=Buffer.from(b);return left.length===right.length&&timingSafeEqual(left,right);};
const frame=(raw:string):unknown=>parseFactoryJson(raw);
const entrySource=(resources:string)=>{const entry=JSON.parse(generationRead(path.join(resources,'customer-host-entry.json'),16384).toString('utf8'));if(!((entry.kind==='aglit-customer-controller-entry-v1'&&entry.hostUpdateProtocol==='warm-generation-v1')||(entry.kind==='aglit-customer-controller-entry-v2'&&entry.hostUpdateProtocol==='warm-generation-v2'&&entry.setupSource==='official-vendor-image'))||typeof entry.sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(entry.sourceCommit))throw hostGenerationDenied();return entry.sourceCommit as string;};
function record(file:string,value:unknown){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function environment():NodeJS.ProcessEnv{
  const env:NodeJS.ProcessEnv={NODE_ENV:'production',PATH:process.platform==='darwin'?'/usr/bin:/bin:/usr/sbin:/sbin':path.win32.join(process.env.SystemRoot!,'System32')};
  if(process.platform==='darwin'){const selected=customerHostNamespace().launchReleaseUrl;if(selected!==undefined)env.AGLIT_PUBLIC_RELEASE_URL=selected;}
  for(const name of ['HOME','USER','LOGNAME','TMPDIR','SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA','ProgramData','TEMP','TMP'])if(process.env[name]!==undefined)env[name]=process.env[name];return env;
}
function lines(stream:NodeJS.ReadableStream){
  let pending='',failure=false;const buffered:string[]=[],waiters:{resolve:(line:string)=>void;reject:(error:Error)=>void}[]=[];
  const fail=()=>{failure=true;for(const waiter of waiters.splice(0))waiter.reject(hostGenerationDenied());};
  stream.on('data',(chunk:Buffer)=>{pending+=chunk.toString('utf8');if(pending.length>131072){fail();return;}let at:number;while((at=pending.indexOf('\n'))>=0){const line=pending.slice(0,at).replace(/\r$/,'');pending=pending.slice(at+1);if(!line.startsWith(prefix))continue;if(Buffer.byteLength(line)>65536||buffered.length>=2){fail();return;}const waiter=waiters.shift();if(waiter)waiter.resolve(line.slice(prefix.length));else buffered.push(line.slice(prefix.length));}});stream.once('end',fail);stream.once('error',fail);
  return async(timeout=90000)=>{if(failure)throw hostGenerationDenied();if(buffered.length)return buffered.shift()!;return new Promise<string>((resolve,reject)=>{const waiter={resolve:(line:string)=>{clearTimeout(timer);resolve(line);},reject:(error:Error)=>{clearTimeout(timer);reject(error);}};const timer=setTimeout(()=>{const at=waiters.indexOf(waiter);if(at>=0)waiters.splice(at,1);reject(hostGenerationDenied());},timeout);waiters.push(waiter);});};
}
function originalExecutable(profile:string,source:string,app:App):string{
  const current=currentGeneration(profile);
  if(current){if(current.value.sourceCommit!==source)throw hostGenerationDenied();return generationExecutable(profile,source);}
  if(process.platform==='win32')return path.win32.join(process.env.LOCALAPPDATA!,'Programs','Aglit AI','Aglit AI.exe');
  const bundle=customerHostNamespace().macBundleName;
  const home=path.join(process.env.HOME!,'Applications',bundle,'Contents','MacOS','Aglit AI'),system=path.join('/Applications',bundle,'Contents/MacOS/Aglit AI');
  const candidates=[home,system].filter(file=>fs.existsSync(file)&&entrySource(path.resolve(file,'../../Resources'))===source);
  if(candidates.length!==1)throw hostGenerationDenied();void app;return candidates[0];
}
function assertActivatedCurrent(profile:string,current:ReturnType<typeof currentGeneration>):void{
  if(!current)throw hostGenerationDenied();const value=current.value;
  const proof=parseHostGenerationReady(JSON.parse(generationPrivateRead(path.join(generationDirectoryFor(profile,value.sourceCommit),'active-'+value.requestId+'.json')).toString('utf8')));
  const pending=path.join(profile,'host-generation-pending.json'),completed=path.join(generationDirectoryFor(profile,value.sourceCommit),'completed-'+value.requestId+'.json');
  const ticket=parseHostGenerationTicket(JSON.parse(generationPrivateRead(fs.existsSync(pending)?pending:completed).toString('utf8')));
  if(proof.kind!==(value.kind==='aglit-host-generation-current-v2'?'aglit-host-generation-ready-v2':'aglit-host-generation-ready-v1')||ticket.kind!==(value.kind==='aglit-host-generation-current-v2'?'aglit-host-generation-ticket-v2':'aglit-host-generation-ticket-v1')||proof.phase!=='active'||proof.requestId!==value.requestId||proof.sourceCommit!==value.sourceCommit||proof.receiptSha256!==value.receiptSha256||proof.resourcesSha256!==value.resourcesSha256||proof.identitySha256!==value.identitySha256||proof.accountSha256!==value.accountSha256||proof.accountState!==value.accountState||proof.pid!==value.pid||proof.birth!==value.birth||ticket.requestId!==value.requestId||ticket.sourceCommit!==value.sourceCommit||!matches(proof.capability,ticket.capability))throw hostGenerationDenied();
}

/** Called before ready/profile locking. A public selector grants no authority:
 * only the exact private parent pipe, owned generation and original native PID do. */
export async function prepareHostGenerationStandby(app:App,profile:string):Promise<{
  ticket:HostGenerationTicket;active():boolean;restoreSession(session:Session):Promise<void>;activate(deps:{identity():Promise<string>;ready():Promise<void>;commitNative?():Promise<void>}):Promise<void>;
}|undefined>{
  const selectors=process.argv.filter(value=>value.startsWith('--aglit-host-generation-standby'));
  if(!selectors.length)return;
  const requestId=selectors[0].slice(selector.length);
  if(selectors.length!==1||!selectors[0].startsWith(selector)||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId)||!isPrivateCustomerProfile(profile))throw hostGenerationDenied();
  const source=entrySource(process.resourcesPath),directory=generationDirectoryFor(profile,source);
  if(generationCanonical(fs.realpathSync(process.execPath))!==generationCanonical(generationExecutable(profile,source))||generationCanonical(process.resourcesPath)!==generationCanonical(generationResources(profile,source)))throw hostGenerationDenied();
  const saved=parseHostGenerationTicket(JSON.parse(generationPrivateRead(path.join(profile,'host-generation-pending.json')).toString('utf8')));
  if(saved.requestId!==requestId||saved.sourceCommit!==source||saved.previousPid!==process.ppid||saved.version!==app.getVersion())throw hostGenerationDenied();
  // Separate Chromium state prevents concurrent writers in the original profile.
  // Actual original Console login cookies arrive only over the admitted private pipe.
  const chromium=path.join(directory,'chromium-'+requestId);fs.mkdirSync(chromium,{mode:0o700});app.setPath('sessionData',chromium);
  const next=lines(process.stdin);process.stdin.resume();
  const ticket=parseHostGenerationTicket(frame(await next()));
  if(ticket.requestId!==requestId||ticket.sourceCommit!==source||ticket.previousPid!==process.ppid||ticket.version!==app.getVersion())throw hostGenerationDenied();
  await admitGeneration(profile,source,ticket.receiptSha256,ticket.resourcesSha256);
  const previous=originalExecutable(profile,ticket.previousSource,app);
  if(await generationProcess(ticket.previousPid,previous)!==ticket.previousBirth)throw hostGenerationDenied();
  if(JSON.stringify(saved)!==JSON.stringify(ticket))throw hostGenerationDenied();
  const birth=await generationProcess(process.pid,generationExecutable(profile,source));
  process.stdout.write(prefix+JSON.stringify({kind:'aglit-host-generation-session-request-v1',requestId,capability:ticket.capability,sourceCommit:source,pid:process.pid,birth})+'\n');
  const session=parseHostGenerationSession(frame(await next()));
  if(session.requestId!==requestId||!matches(session.capability,ticket.capability)||session.accountSha256!==ticket.accountSha256||session.accountState!==ticket.accountState)throw hostGenerationDenied();
  let active=false;
  const send=(phase:'standby'|'active',birth:string)=>{const proof:HostGenerationReady={kind:ticket.kind==='aglit-host-generation-ticket-v2'?'aglit-host-generation-ready-v2':'aglit-host-generation-ready-v1',requestId,capability:ticket.capability,sourceCommit:source,receiptSha256:ticket.receiptSha256,resourcesSha256:ticket.resourcesSha256,identitySha256:ticket.identitySha256,accountSha256:ticket.accountSha256,accountState:ticket.accountState,pid:process.pid,birth,phase};process.stdout.write(prefix+JSON.stringify(proof)+'\n');};
  return{ticket,active:()=>active,restoreSession:(target)=>restoreHostConsoleSession(target,session),async activate(deps){
    await deps.ready();if(await deps.identity()!==ticket.identitySha256)throw hostGenerationDenied();const birth=await generationProcess(process.pid,generationExecutable(profile,source));send('standby',birth);
    const decision=parseHostGenerationDecision(frame(await next(20*60*1000)));
    if(decision.kind!==(ticket.kind==='aglit-host-generation-ticket-v2'?'aglit-host-generation-decision-v2':'aglit-host-generation-decision-v1')||decision.requestId!==requestId||!matches(decision.capability,ticket.capability)||decision.action!=='commit')throw hostGenerationDenied();
    const committed=currentGeneration(profile)?.value;
    if(!committed||committed.requestId!==requestId||committed.sourceCommit!==source||committed.receiptSha256!==ticket.receiptSha256||committed.resourcesSha256!==ticket.resourcesSha256||committed.identitySha256!==ticket.identitySha256||committed.accountSha256!==ticket.accountSha256||committed.accountState!==ticket.accountState||committed.pid!==process.pid||committed.birth!==birth)throw hostGenerationDenied();
    await deps.ready();if(await deps.identity()!==ticket.identitySha256||await generationProcess(ticket.previousPid,previous)!==ticket.previousBirth||!app.requestSingleInstanceLock())throw hostGenerationDenied();
    // All fallible remote readiness checks precede the final native completion.
    // After its first active lease, publish the active proof without another network gate.
    await deps.commitNative?.();
    active=true;send('active',birth);process.stdin.pause();
  }};
}

/** Only the incumbent main process owns this authority transfer. Any failure or
 * uncertain commit retains both occurrences; no PID is killed and no replay is inferred. */
export async function handoffHostGeneration(deps:{app:App;profile:string;resourcesPath:string;mode:HostGenerationTicket['mode'];sourceCommit:string;version:string;receiptSha256:string;resourcesSha256:string;
  assertOwner():Promise<void>;identity():Promise<string>;account():Promise<HostConsoleAccount>;session(requestId:string,capability:string,account:HostConsoleAccount):Promise<HostGenerationSession>;beforeCommit?():Promise<void>;prepareNative?(ticket:HostGenerationTicket):Promise<void>;commitNative?(ticket:HostGenerationTicket,ready:HostGenerationReady):Promise<void>;assertTransferred?():Promise<void>;reserve():()=>void;retire():Promise<void>;
}):Promise<'applying'>{
  await deps.assertOwner();const previousEntry=generationRead(path.join(deps.resourcesPath,'customer-host-entry.json'),16384),previousSource=entrySource(deps.resourcesPath),previousExecutable=fs.realpathSync(process.execPath),before=currentGeneration(deps.profile);
  if(before&&(before.value.sourceCommit!==previousSource||generationCanonical(previousExecutable)!==generationCanonical(generationExecutable(deps.profile,previousSource))))throw hostGenerationDenied();
  if(!before&&generationCanonical(previousExecutable)!==generationCanonical(originalExecutable(deps.profile,previousSource,deps.app)))throw hostGenerationDenied();
  const pending=path.join(deps.profile,'host-generation-pending.json');
  if(fs.existsSync(pending))throw hostGenerationDenied();
  const targetReceipt=await admitGeneration(deps.profile,deps.sourceCommit,deps.receiptSha256,deps.resourcesSha256);
  // Adopted guests keep their existing v1 authority handoff even when the
  // admitted Mac app also supports the vendor-only native v2 transfer.
  const adoptedMacV2=deps.mode==='adopted'&&process.platform==='darwin'&&targetReceipt.platform==='mac'&&targetReceipt.hostUpdateProtocol==='warm-generation-v2';
  if(targetReceipt.hostUpdateProtocol!==(deps.mode==='vendor-customer'?'warm-generation-v2':'warm-generation-v1')&&!adoptedMacV2)throw hostGenerationDenied();
  const ticket=parseHostGenerationTicket({kind:deps.mode==='vendor-customer'?'aglit-host-generation-ticket-v2':'aglit-host-generation-ticket-v1',mode:deps.mode,requestId:randomUUID(),capability:randomBytes(32).toString('hex'),sourceCommit:deps.sourceCommit,version:deps.version,receiptSha256:deps.receiptSha256,resourcesSha256:deps.resourcesSha256,previousSource,previousPid:process.pid,previousBirth:await generationProcess(process.pid,previousExecutable),identitySha256:await deps.identity(),...await deps.account()});
  record(pending,ticket);
  await deps.prepareNative?.(ticket);
  const miniComputer=process.platform==='win32'?customerMiniComputerArgument(process.argv):undefined;
  const child=spawn(generationExecutable(deps.profile,deps.sourceCommit),[selector+ticket.requestId,...(miniComputer?[customerMiniComputerSchema.flag+miniComputer]:[])],{env:environment(),stdio:['pipe','pipe','pipe'],windowsHide:true}) as ChildProcessWithoutNullStreams;
  child.stdin.on('error',()=>{});child.stderr.on('data',(bytes:Buffer)=>bytes.fill(0));const next=lines(child.stdout);let committed=false,release:(()=>void)|undefined;
  child.once('error',()=>{});
  try{
    await new Promise<void>((resolve,reject)=>{child.once('spawn',()=>resolve());child.once('error',()=>reject(hostGenerationDenied()));});
    child.stdin.write(prefix+JSON.stringify(ticket)+'\n');
    const request=parseHostGenerationSessionRequest(frame(await next(20*60*1000)));
    if(request.requestId!==ticket.requestId||!matches(request.capability,ticket.capability)||request.sourceCommit!==ticket.sourceCommit||request.pid!==child.pid||request.birth!==await generationProcess(request.pid,generationExecutable(deps.profile,ticket.sourceCommit))||child.exitCode!==null)throw hostGenerationDenied();
    await deps.assertOwner();const session=await deps.session(ticket.requestId,ticket.capability,{accountState:ticket.accountState,accountSha256:ticket.accountSha256});child.stdin.write(prefix+JSON.stringify(session)+'\n');for(const cookie of session.cookies)cookie.value='';session.cookies.length=0;
    const ready=parseHostGenerationReady(frame(await next(20*60*1000)));
    const verify=async(proof:HostGenerationReady,phase:'standby'|'active')=>{
      if(proof.kind!==(ticket.kind==='aglit-host-generation-ticket-v2'?'aglit-host-generation-ready-v2':'aglit-host-generation-ready-v1')||proof.phase!==phase||proof.requestId!==ticket.requestId||!matches(proof.capability,ticket.capability)||proof.sourceCommit!==ticket.sourceCommit||proof.receiptSha256!==ticket.receiptSha256||proof.resourcesSha256!==ticket.resourcesSha256||proof.identitySha256!==ticket.identitySha256||proof.accountSha256!==ticket.accountSha256||proof.accountState!==ticket.accountState||proof.pid!==child.pid||proof.birth!==await generationProcess(proof.pid,generationExecutable(deps.profile,ticket.sourceCommit))||child.exitCode!==null)throw hostGenerationDenied();
      await deps.assertOwner();if(JSON.stringify(await deps.account())!==JSON.stringify({accountState:ticket.accountState,accountSha256:ticket.accountSha256}))throw hostGenerationDenied();if(phase==='active'&&deps.assertTransferred)await deps.assertTransferred();else if(await deps.identity()!==ticket.identitySha256)throw hostGenerationDenied();
      if(!generationRead(path.join(deps.resourcesPath,'customer-host-entry.json'),16384).equals(previousEntry)||await generationProcess(process.pid,previousExecutable)!==ticket.previousBirth)throw hostGenerationDenied();
    };
    await verify(ready,'standby');await admitGeneration(deps.profile,ticket.sourceCommit,ticket.receiptSha256,ticket.resourcesSha256);
    await deps.beforeCommit?.();release=deps.reserve();await verify(ready,'standby');
    // From the first possible native/catalog write onward, an exception is
    // uncertain transfer and must never reactivate the incumbent's authority.
    committed=true;await deps.commitNative?.(ticket,ready);
    commitGeneration(deps.profile,{kind:ticket.kind==='aglit-host-generation-ticket-v2'?'aglit-host-generation-current-v2':'aglit-host-generation-current-v1',requestId:ticket.requestId,sourceCommit:ticket.sourceCommit,version:ticket.version,receiptSha256:ticket.receiptSha256,resourcesSha256:ticket.resourcesSha256,previousSource,identitySha256:ticket.identitySha256,accountSha256:ticket.accountSha256,accountState:ticket.accountState,pid:ready.pid,birth:ready.birth},before?.bytes);
    deps.app.releaseSingleInstanceLock();
    child.stdin.write(prefix+JSON.stringify({kind:ticket.kind==='aglit-host-generation-ticket-v2'?'aglit-host-generation-decision-v2':'aglit-host-generation-decision-v1',requestId:ticket.requestId,capability:ticket.capability,action:'commit'})+'\n');
    const active=parseHostGenerationReady(frame(await next()));await verify(active,'active');
    record(path.join(generationDirectoryFor(deps.profile,ticket.sourceCommit),'active-'+ticket.requestId+'.json'),active);
    child.stdin.end();child.stdout.removeAllListeners('data');child.stdout.resume();child.unref();await deps.retire();return'applying';
  }catch(error){
    if(!committed){release?.();child.stdin.end(prefix+JSON.stringify({kind:ticket.kind==='aglit-host-generation-ticket-v2'?'aglit-host-generation-decision-v2':'aglit-host-generation-decision-v1',requestId:ticket.requestId,capability:ticket.capability,action:'abort'})+'\n');}
    // After catalog commit, old authority stays reserved. Neither an uncertain
    // candidate nor an old quiescent process may be silently replayed/killed.
    throw error;
  }
}

/** Canonical installed app is a launcher after the first successful generation.
 * It follows only a locally owned, native-admitted receipt, never a supplied path. */
export async function launchCurrentHostGeneration(app:App,profile:string,releaseSelector?:CustomerPublicReleaseCheck):Promise<boolean>{
  const current=currentGeneration(profile);if(!current)return false;
  // Missing active acknowledgement means an interrupted transfer, never replay.
  assertActivatedCurrent(profile,current);
  const source=entrySource(process.resourcesPath);
  if(source===current.value.sourceCommit){
    if(generationCanonical(fs.realpathSync(process.execPath))!==generationCanonical(generationExecutable(profile,source)))throw hostGenerationDenied();
    const chromium=path.join(generationDirectoryFor(profile,source),'chromium-'+current.value.requestId),s=fs.lstatSync(chromium);
    if(!s.isDirectory()||s.isSymbolicLink()||generationCanonical(fs.realpathSync(chromium))!==generationCanonical(chromium)||process.platform==='darwin'&&(s.uid!==process.getuid?.()||(s.mode&0o077)))throw hostGenerationDenied();app.setPath('sessionData',chromium);
    await admitGeneration(profile,source,current.value.receiptSha256,current.value.resourcesSha256);return false;
  }
  await admitGeneration(profile,current.value.sourceCommit,current.value.receiptSha256,current.value.resourcesSha256);
  const args=releaseSelector?[CUSTOMER_PUBLIC_RELEASE_CHECK_FLAG+Buffer.from(JSON.stringify(parseCustomerPublicReleaseCheck(releaseSelector))).toString('base64url')]:[];
  const miniComputer=process.platform==='win32'?customerMiniComputerArgument(process.argv):undefined;
  if(miniComputer)args.push(customerMiniComputerSchema.flag+miniComputer);
  const child=spawn(generationExecutable(profile,current.value.sourceCommit),args,{detached:!releaseSelector,stdio:releaseSelector?'inherit':'ignore',env:environment(),windowsHide:false});
  await new Promise<void>((resolve,reject)=>{child.once('error',()=>reject(hostGenerationDenied()));if(releaseSelector)child.once('close',code=>code===0?resolve():reject(hostGenerationDenied()));else child.once('spawn',()=>{child.unref();resolve();});});void app;return true;
}
