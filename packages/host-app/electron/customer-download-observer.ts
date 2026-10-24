import fs from 'node:fs';
import path from 'node:path';
import {type BrowserWindow} from 'electron';
import {customerHostProfileCreationWitness,isPrivateCustomerProfile} from './customer-host-package';
import {ensureCustomerWindowsPrivateDirectory} from './customer-windows-guest-custody';
import {CUSTOMER_HOST_CONSOLE_ORIGIN} from '../../host-setup-shared/src/contracts/customer-host-console';
const contract=require('../../host-setup-shared/src/contracts/customer-download-native-acceptance.cjs');
const {processIdentity,hashFile}=require('../../host-setup-shared/src/native/customer-download-process.cjs');
const {readMaintenance}=require('../../host-setup-shared/src/native/customer-download-maintenance.cjs');

type Viewer={sessionId:string;chatSessionId:string;streamId:string;target:Record<string,unknown>;createdAt:number;connectedObservedAt:number};
export type CustomerDownloadQualification={
 readonly phase:'first'|'reopen';readonly sourceCommit:string;readonly scopeId:string;
 assert():Promise<void>;observe():Promise<void>;
 progress():Readonly<Record<'configuration'|'guest'|'runtime'|'viewer'|'input',boolean>>;
};
export type CustomerDownloadObservation={configuration:Record<string,unknown>;guest:Record<string,unknown>;runtime:Record<string,unknown>;input?:Record<string,unknown>};


/** Passive source-owned native event producer in an admitted administrative
 * maintenance window. This is never a renderer receipt endpoint. The collector
 * separately observes the actual installed process and native installer launch.
 * No observation starts a chat, tool, VM or input, or grants account access. */
export function createCustomerDownloadObserver(deps:{
 resourcesPath:string;adopted:boolean;owner:object;window():BrowserWindow;
 assertOwner():Promise<void>;assertCleanup():Promise<void>;
 read(since:number,producerSourceCommit:string,viewer?:Viewer):Promise<CustomerDownloadObservation>;
}){
 // The command-line switch requests a run; only the installed package, original
 // native owner and active root maintenance receipt below can authorize it.
 const qualificationRequested=process.argv.includes('--aglit-public-qualification')||process.env.AGLIT_CUSTOMER_PUBLIC_QUALIFICATION==='1';
 const startedAt=Date.now();let disabled=deps.adopted,ready=false,closed=false,busy=false;
 let sequence=0,previous:string|null=null,viewer:Viewer|undefined,viewerCount=0,activeReceiptSha256:string|undefined;
 const peers=new Set<string>();
 const events=new Set<string>();let timer:ReturnType<typeof setInterval>|undefined;
 const witness=customerHostProfileCreationWitness();
 let journal:number|undefined,journalSize=0,journalIdentity:string|undefined;
 let producerSourceCommit='';let qualification:CustomerDownloadQualification|null=null;
 const fail=()=>{disabled=true;if(timer)clearInterval(timer);if(journal!==undefined){fs.closeSync(journal);journal=undefined;}};
 const send=async(value:object)=>{
  if(journal===undefined)throw Error('Original native event journal required');
  const file=path.join(witness.profile,'customer-download-native-observation/events.jsonl'),st=fs.fstatSync(journal),named=fs.lstatSync(file);
  if(journalIdentity!==[st.dev,st.ino].join(':')||st.size!==journalSize||!named.isFile()||named.isSymbolicLink()||named.nlink!==1||[named.dev,named.ino].join(':')!==journalIdentity||named.size!==journalSize)throw Error('Original native event journal changed');
  const bytes=Buffer.from(contract.canonical(value)+'\n');if(journalSize+bytes.length>1048576)throw Error('Bounded native journal required');
  let at=0;while(at<bytes.length)at+=fs.writeSync(journal,bytes,at,bytes.length-at);fs.fsyncSync(journal);journalSize+=bytes.length;
 };
 const emit=async(name:string,payload:object)=>{
  if(disabled||closed||events.has(name))throw Error('Original native event sequence required');
  await deps.assertOwner();if(!activeReceiptSha256||readMaintenance().sha256!==activeReceiptSha256)throw Error('Original active qualification window changed');const event=contract.createEvent(name,payload,sequence,previous);
  await send(event);previous=event.eventSha256;sequence++;events.add(name);
 };
 const profileIdentity=()=>{
  if(!isPrivateCustomerProfile(witness.profile))throw Error('Original private customer profile required');
  const s=fs.lstatSync(witness.profile);return contract.hash(contract.canonical({path:witness.profile,dev:s.dev,ino:s.ino,uid:s.uid}));
 };
 const observe=async()=>{
  if(!ready||disabled||closed||busy)return;busy=true;
  try{
   await deps.assertOwner();const current=await deps.read(startedAt,producerSourceCommit,viewer);
   if(!events.has('configuration'))await emit('configuration',current.configuration);
   if(!events.has('guest'))await emit('guest',current.guest);
   // Do not freeze the one runtime event before the genuine native tool ledger
   // is complete. Legacy passive observers retain their original contract.
   if(!events.has('runtime')&&(!qualificationRequested||current.runtime.nativeToolChecks))await emit('runtime',current.runtime);
   if(viewer&&!events.has('viewer'))await observeVideo(viewer);
   if(current.input&&!events.has('input')&&events.has('viewer'))await emit('input',current.input);
  }catch{/* Missing, pending or revoked native evidence is never converted into success. */}
  finally{busy=false;}
 };
 const videoProbe=String.raw`(()=>{
  const candidates=[...document.querySelectorAll('video')].filter(v=>{const r=v.getBoundingClientRect(),s=getComputedStyle(v);return r.width>=64&&r.height>=64&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&s.visibility==='visible'&&s.display!=='none'&&Number(s.opacity)>0&&v.srcObject instanceof MediaStream&&v.srcObject.active&&!v.paused&&!v.ended&&v.readyState>=2&&v.videoWidth>=64&&v.videoHeight>=64&&v.srcObject.getVideoTracks().some(t=>t.readyState==='live'&&t.enabled)});
  if(candidates.length!==1)return null;const v=candidates[0],r=v.getBoundingClientRect(),q=v.getVideoPlaybackQuality();
  const canvas=new OffscreenCanvas(256,144),context=canvas.getContext('2d',{willReadFrequently:true});if(!context)return null;context.drawImage(v,0,0,256,144);const decodedPixels=Array.from(context.getImageData(0,0,256,144).data);
  return {decodedPixels,x:Math.ceil(r.x),y:Math.ceil(r.y),width:Math.floor(r.width),height:Math.floor(r.height),decoded:q.totalVideoFrames,dropped:q.droppedVideoFrames,mediaTime:v.currentTime,track:v.srcObject.getVideoTracks()[0].id};
 })()`;
 const frame=async()=>{
  const w=deps.window();if(w.isDestroyed()||!w.isVisible()||new URL(w.webContents.getURL()).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)throw Error('Actual native Console video required');
  const before=await w.webContents.executeJavaScript(videoProbe,false);
  if(!before||!Number.isSafeInteger(before.decoded)||before.decoded<1||before.width>8192||before.height>8192)throw Error('Actual decoded video required');
  const image=await w.webContents.capturePage({x:before.x,y:before.y,width:before.width,height:before.height});
  const after=await w.webContents.executeJavaScript(videoProbe,false);
  if(!after||before.track!==after.track||['x','y','width','height'].some(k=>before[k]!==after[k])||after.decoded<before.decoded)throw Error('Original native video changed');
  if(!Array.isArray(after.decodedPixels)||after.decodedPixels.length!==256*144*4||!after.decodedPixels.every((p:unknown)=>Number.isSafeInteger(p)&&Number(p)>=0&&Number(p)<=255))throw Error('Actual decoded video pixels required');
  const decoded=Buffer.from(after.decodedPixels);delete after.decodedPixels;
  const pixels=image.toBitmap();try{
   if(pixels.length<64*64*4)throw Error('Actual native video pixels required');
   const channels=Array.from({length:3},()=>({min:255,max:0,sum:0,squares:0})),n=pixels.length/4;
   for(let i=0;i<pixels.length;i+=4)for(let c=0;c<3;c++){const p=pixels[i+c],v=channels[c];v.min=Math.min(v.min,p);v.max=Math.max(v.max,p);v.sum+=p;v.squares+=p*p;}
   // Spatial variation per channel rejects uniform green as well as black/white.
   if(channels.every(v=>v.max-v.min<8||v.squares/n-(v.sum/n)**2<4))throw Error('Nonblank native video required');
   const decodedChannels=Array.from({length:3},()=>({min:255,max:0,sum:0,squares:0})),count=decoded.length/4;
   for(let i=0;i<decoded.length;i+=4)for(let c=0;c<3;c++){const p=decoded[i+c],v=decodedChannels[c];v.min=Math.min(v.min,p);v.max=Math.max(v.max,p);v.sum+=p;v.squares+=p*p;}
   if(decodedChannels.every(v=>v.max-v.min<8||v.squares/count-(v.sum/count)**2<4))throw Error('Nonblank decoded native video required');
   return{...after,sha256:contract.hash(pixels),decodedSha256:contract.hash(decoded)};
  }finally{pixels.fill(0);decoded.fill(0);}
 };
 const observeVideo=async(binding:Viewer)=>{
  if(viewerCount!==1)throw Error('One original native desktop peer required');const first=await frame();
  await new Promise<void>(resolve=>setTimeout(resolve,1500));await deps.assertOwner();
  if(viewer!==binding||viewerCount!==1)throw Error('Original native peer changed');const second=await frame();
  if(first.track!==second.track||first.width!==second.width||first.height!==second.height||second.decoded<=first.decoded||second.mediaTime<=first.mediaTime||first.sha256===second.sha256||first.decodedSha256===second.decodedSha256)throw Error('Fresh changing native video required');
  await emit('viewer',{webRtcSessionId:binding.sessionId,chatSessionId:binding.chatSessionId,streamId:binding.streamId,createdAt:binding.createdAt,connectedObservedAt:binding.connectedObservedAt,targetSha256:contract.hash(contract.canonical(binding.target)),firstFrameSha256:first.sha256,secondFrameSha256:second.sha256,firstDecodedFrameSha256:first.decodedSha256,secondDecodedFrameSha256:second.decodedSha256,framesDecodedBefore:first.decoded,framesDecodedAfter:second.decoded,width:second.width,height:second.height});
 };
 const initialize=async()=>{
  if(disabled)return;await deps.assertOwner();
  const active=readMaintenance(),scope=active.receipt;activeReceiptSha256=active.sha256;
  const entryFile=path.join(deps.resourcesPath,'customer-host-entry.json'),entry=JSON.parse(fs.readFileSync(entryFile,'utf8'));
  const identity=processIdentity(process.pid),entrySha256=hashFile(entryFile),appAsarSha256=hashFile(path.join(deps.resourcesPath,'app.asar')),executableSha256=hashFile(process.execPath);
  const expectedExecutable=process.platform==='darwin'?path.join(scope.appPath,'Contents/MacOS/Aglit AI'):path.join(scope.appPath,'Aglit AI.exe');
  if(scope.phase!=='active'||scope.profilePath!==witness.profile||path.resolve(process.execPath)!==expectedExecutable||entry.buildFlavor||entry.sourceCommit!==scope.candidate.sourceCommit||entry.version!==scope.candidate.versionString||entrySha256!==scope.candidate.entrySha256||appAsarSha256!==scope.candidate.asarSha256||executableSha256!==scope.candidate.executableSha256)throw Error('Actual admitted final customer package required');
  producerSourceCommit=entry.sourceCommit;
  const directory=path.join(witness.profile,'customer-download-native-observation'),file=path.join(directory,'events.jsonl');
  const phase=witness.absentBeforeConfiguration?'first':'reopen';
  if(phase==='first'){
   if(fs.existsSync(directory))throw Error('Fresh native journal already exists');
   if(process.platform==='win32')await ensureCustomerWindowsPrivateDirectory(directory);else fs.mkdirSync(directory,{mode:0o700});
   journal=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  }else{
   if(!isPrivateCustomerProfile(directory))throw Error('Original private native journal required');
   const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let rows:any[];
   try{const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.size<1||st.size>1048576||process.platform!=='win32'&&(st.uid!==process.getuid?.()||(st.mode&63)))throw Error('Original native journal required');
    const raw=fs.readFileSync(fd,'utf8');if(!raw.endsWith('\n'))throw Error('Original native journal incomplete');rows=raw.trimEnd().split('\n').map(line=>JSON.parse(line));contract.chain(rows);
    const first=rows[0];if(rows.filter(row=>row.event==='launch').length!==1||rows[rows.length-1]?.event!=='cleanup'||first.payload.scopeId!==scope.scopeId||first.payload.sourceCommit!==entry.sourceCommit||first.payload.profileIdentitySha256!==profileIdentity()||first.payload.nativeOwnerSha256!==contract.hash(contract.canonical(deps.owner)))throw Error('Original closed first customer run required');
    sequence=rows.length;previous=rows[rows.length-1].eventSha256;
   }finally{fs.closeSync(fd);}
   journal=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_APPEND|fs.constants.O_NOFOLLOW);
  }
  const js=fs.fstatSync(journal!);journalSize=js.size;journalIdentity=[js.dev,js.ino].join(':');
  await emit('launch',{scopeId:scope.scopeId,sourceCommit:entry.sourceCommit,entrySha256,appAsarSha256,executableSha256,appPath:path.resolve(process.execPath),profileIdentitySha256:profileIdentity(),nativeOwnerSha256:contract.hash(contract.canonical(deps.owner)),phase,pid:process.pid,birthDigest:identity.birthDigest,startedAt});
  ready=true;
  if(qualificationRequested){
   const admittedProfileIdentity=profileIdentity();
   qualification=Object.freeze({phase,sourceCommit:entry.sourceCommit,scopeId:scope.scopeId,
    async assert(){
     if(disabled||closed||!ready||deps.adopted)throw Error('Active original public qualification required');
     await deps.assertOwner();const current=readMaintenance();
     if(current.sha256!==activeReceiptSha256||current.receipt.phase!=='active'||profileIdentity()!==admittedProfileIdentity||
      path.resolve(process.execPath)!==expectedExecutable||hashFile(entryFile)!==entrySha256||
      hashFile(path.join(deps.resourcesPath,'app.asar'))!==appAsarSha256||hashFile(process.execPath)!==executableSha256)throw Error('Original installed public qualification changed');
    },
    async observe(){await qualification!.assert();await observe();},
    progress:()=>Object.freeze({configuration:events.has('configuration'),guest:events.has('guest'),runtime:events.has('runtime'),viewer:events.has('viewer'),input:events.has('input')}),
   });
  }
  timer=setInterval(()=>{void observe();},4000);
 };
 const initialized=disabled?Promise.resolve():initialize().catch(fail);
 return{
  /** Main-process-only capability. No caller flag, renderer event or claimed
   * employee ID can substitute for the native admission performed above. */
  async qualification():Promise<CustomerDownloadQualification|null>{await initialized;if(qualification)await qualification.assert();return qualification;},
  /** Called only after the authenticated SDK response and original frame/lease checks. */
  response(method:string,route:string,status:number,bytes:Buffer){
   if(disabled||closed||status<200||status>=300)return;
   if(method==='DELETE'){try{const match=/^\/chats\/([A-Za-z0-9_-]+)\/remote-desktop\/webrtc\/sessions\/([A-Za-z0-9_-]+)$/.exec(route),value=JSON.parse(bytes.toString('utf8'));if(match&&value.success===true&&value.sessionId===match[2]){peers.delete(match[2]);viewerCount=peers.size;if(viewer?.sessionId===match[2])viewer=undefined;}}catch{}return;}
   if(method!=='POST'||route!=='/chats/remote-desktop/webrtc/connect')return;
   try{const value=JSON.parse(bytes.toString('utf8'));
    if(value.success!==true||!['sessionId','chatSessionId','streamId'].every(k=>typeof value[k]==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value[k]))||value.target?.streamType!=='desktop'||!Number.isSafeInteger(value.createdAt)||value.createdAt<1)return;
    if(viewer?.sessionId===value.sessionId)return;peers.add(value.sessionId);viewerCount=peers.size;viewer={...value,connectedObservedAt:Date.now()};void observe();
   }catch{/* No caller data becomes native evidence. */}
  },
  async preflightCleanup(){if(!disabled&&ready&&!closed&&['configuration','guest','runtime','viewer','input'].every(name=>events.has(name)))await deps.assertCleanup();},
  async cleanup(){if(disabled||!ready||closed)return;if(timer)clearInterval(timer);while(busy)await new Promise<void>(r=>setTimeout(r,50));
   if(['configuration','guest','runtime','viewer','input'].every(name=>events.has(name))){await deps.assertCleanup();await emit('cleanup',{reason:'ordinary-host-quit',guest:'joined',transport:'closed'});}
   closed=true;if(journal!==undefined){fs.closeSync(journal);journal=undefined;}
  },
 };
}
