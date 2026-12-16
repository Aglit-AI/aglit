import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {ControllerCandidate} from '@aglit-ai/pipeline-app/controller-supervisor';
import {validateManifest,verifyManifest} from '@aglit-ai/pipeline-app/controller-manifest';
const {holdPublicFiles,holdPrivateFiles}=require('../deploy/runtime-release-windows-custody.cjs');

function installedRoot():string {
 // Managed signed generations may execute outside the native baseline's
 // resourcesPath. The compiled module directory identifies the actual code.
 const compiled=path.basename(__dirname)==='electron'&&path.basename(path.dirname(__dirname))==='desktop-app'
  ? __dirname : path.basename(__dirname)==='api'&&path.basename(path.dirname(__dirname))==='desktop-app'
    ? path.join(__dirname,'..','electron') : undefined;
 if(compiled){
  const root=fs.realpathSync(compiled);
  if(!fs.existsSync(path.join(root,'pipeline-controller-manifest.json')))throw Error('Executing installed generation has no packaged pipeline worker.');
  return root;
 }
 const resources=(process as NodeJS.Process&{resourcesPath?:string}).resourcesPath;
 if(!resources||!path.isAbsolute(resources))throw Error('Actual installed controller resources are unavailable.');
 const candidates=[
  path.join(resources,'app.asar.unpacked','dist-electron','desktop-app','electron'),
  path.join(resources,'dist-electron','desktop-app','electron'),
 ];
 const root=candidates.find(value=>fs.existsSync(path.join(value,'pipeline-controller-manifest.json')));
 if(!root||fs.realpathSync(root)!==path.resolve(root))throw Error('Canonical installed controller resources are unavailable.');
 return root;
}
function boundedJson(file:string) {
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>2*1024*1024)throw Error('Installed controller receipt is unavailable.');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}

function holdPosixFiles(files:string[]){
 const descriptors:{file:string;fd:number;stat:fs.Stats}[]=[];
 try{for(const file of files){
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||(stat.uid!==process.getuid?.()&&stat.uid!==0)||(stat.mode&0o022))throw Error('Installed controller file custody changed.');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  const held=fs.fstatSync(fd);
  if(held.dev!==stat.dev||held.ino!==stat.ino||held.size!==stat.size){fs.closeSync(fd);throw Error('Installed controller file changed.');}
  descriptors.push({file,fd,stat});
 }}catch(error){for(const {fd}of descriptors)fs.closeSync(fd);throw error;}
 let closed=false;
 return {assertCurrent(){
  if(closed)throw Error('Installed controller file custody is closed.');
  for(const {file,fd,stat}of descriptors){const held=fs.fstatSync(fd),actual=fs.lstatSync(file);
   if(held.dev!==stat.dev||held.ino!==stat.ino||held.size!==stat.size||actual.dev!==stat.dev||actual.ino!==stat.ino||actual.mtimeMs!==stat.mtimeMs||actual.ctimeMs!==stat.ctimeMs)throw Error('Installed controller file custody changed.');
  }
 },async close(){if(closed)return;closed=true;for(const {fd}of descriptors)fs.closeSync(fd);}};
}
function verifyControllerBuildReceipt(root:string,manifest:ControllerCandidate['manifest']) {
 const manifestFile=path.join(root,'pipeline-controller-manifest.json');
 const info=boundedJson(path.join(root,'..','build-info.json')) as {gitCommit?:unknown;dirty?:unknown;files?:{path:string;sha256:string;bytes:number}[]};
 if(info.dirty!==false||info.gitCommit!==manifest.sourceCommit||!Array.isArray(info.files))throw Error('Installed controller source differs from its native build receipt.');
 const manifestBytes=fs.readFileSync(manifestFile),manifestRow=info.files.find(file=>file.path.replace(/\\/g,'/')==='electron/pipeline-controller-manifest.json');
 if(!manifestRow||manifestRow.bytes!==manifestBytes.length||manifestRow.sha256!==crypto.createHash('sha256').update(manifestBytes).digest('hex'))throw Error('Installed controller manifest is absent from its native build receipt.');
 for(const file of manifest.files){const row=info.files.find(record=>record.path.replace(/\\/g,'/')==='electron/'+file.path);
  if(!row||row.sha256!==file.sha256||row.bytes!==file.size)throw Error('Installed worker closure differs from its native build receipt.');
 }
}

async function holdPackagedController(candidate:ControllerCandidate,root:string) {
 if(path.resolve(candidate.root)!==root||fs.realpathSync(root)!==root)throw Error('Installed native custody cannot admit another controller source.');
 const actual=validateManifest(boundedJson(path.join(root,'pipeline-controller-manifest.json')));
 if(JSON.stringify(actual)!==JSON.stringify(candidate.manifest))throw Error('Installed controller manifest changed.');
 const files=[...actual.files.map(file=>path.join(root,file.path)),path.join(root,'pipeline-controller-manifest.json'),path.join(root,'..','build-info.json')];
 const custody=process.platform==='win32'
  ? await holdPublicFiles(path.dirname(root),files) as {assertCurrent():void;close():Promise<void>}
  : holdPosixFiles(files);
 try{verifyControllerBuildReceipt(root,actual);verifyManifest(root,actual,{nativeCustody:custody});return custody;}
 catch(error){await custody.close();throw error;}
}

export async function holdInstalledControllerCandidate(candidate:ControllerCandidate) {
 return holdPackagedController(candidate,installedRoot());
}
// Metadata for comparing with a live worker only. Launch and adoption always
// take the full verification path below.
export function readInstalledControllerDescriptor():ControllerCandidate {
 const root=installedRoot(),manifest=validateManifest(boundedJson(path.join(root,'pipeline-controller-manifest.json')));
 return {root,manifest};
}
export async function getInstalledControllerCandidate():Promise<ControllerCandidate> {
 const candidate=readInstalledControllerDescriptor();
 const custody=await holdInstalledControllerCandidate(candidate);
 await custody.close();
 return candidate;
}

export async function holdControllerGenerationFiles(candidate:ControllerCandidate,installedAuthority?:string) {
 if(process.platform==='win32'){
  const root=installedAuthority??installedRoot();
  if(path.resolve(candidate.root)===root)return holdPackagedController(candidate,root);
  // After an update, the saved controller selection can still point to an
  // earlier CLI runtime. Reopen it in the same installation before handoff.
  const suffix=path.join('runtime','resources','app.asar.unpacked','dist-electron','desktop-app','electron');
  const generation=path.resolve(root,'../../../../../..');
  const generations=path.dirname(generation);
  if(path.join(generation,suffix)!==root||path.basename(generations)!=='runtimes')
   throw Error('Previous installed Windows controller generation is unavailable.');
  const baseline=path.join(path.dirname(generations),suffix);
  if(candidate.root===baseline)return holdPackagedController(candidate,baseline);
  const [slot]=path.relative(generations,candidate.root).split(path.sep);
  const retained=path.join(generations,slot,suffix);
  if(!/^\d+\.\d+\.\d+-[A-Za-z0-9]{6}$/.test(slot)||candidate.root!==retained)
   throw Error('Previous installed Windows controller generation is unavailable.');
  return holdPackagedController(candidate,retained);
 }
 const manifest=validateManifest(candidate.manifest);
 return holdPosixFiles(manifest.files.map(file=>path.join(candidate.root,file.path)));
}

/** Source Dev uses the same separate scheduler process, but its own profile and
 * compiled worker closure. It cannot adopt installed release state or grants. */
// Every controller refresh verifies the original Dev executable. Reading a
// full Electron binary synchronously blocked chat and desktop events even on
// an idle device. Bound each chunk and verify the open file and path before
// accepting the digest. Never reuse a verification across refreshes.
async function verifyDevelopmentExecutable(executable: string, expected: string): Promise<void> {
 const file=await fs.promises.open(executable,'r');
 try {
  const before=await file.stat({bigint:true});
  if(!before.isFile())throw Error('Original source development runtime required.');
  const hash=crypto.createHash('sha256');
  const chunk=Buffer.allocUnsafe(512*1024);
  for(;;){
   const {bytesRead}=await file.read(chunk,0,chunk.length,null);
   if(!bytesRead)break;
   hash.update(chunk.subarray(0,bytesRead));
  }
  const after=await fs.promises.lstat(executable,{bigint:true});
  if(!after.isFile()||before.dev!==after.dev||before.ino!==after.ino||
     before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs||
     hash.digest('hex')!==expected)throw Error('Original source development runtime required.');
 } finally {await file.close();}
}

async function developmentRoot(): Promise<string> {
 const {app}=require('electron') as typeof import('electron');
 const receipt=require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment();
 if(!app||app.isPackaged||process.env.NODE_ENV!=='development'||!receipt||
    fs.realpathSync(process.execPath)!==receipt.executable)
  throw Error('Original source development runtime required.');
 await verifyDevelopmentExecutable(receipt.executable,receipt.sha256);
 const currentReceipt=require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment();
 if(!currentReceipt||currentReceipt.root!==receipt.root||currentReceipt.profile!==receipt.profile||
    currentReceipt.executable!==receipt.executable||currentReceipt.sha256!==receipt.sha256||
    fs.realpathSync(process.execPath)!==receipt.executable)
  throw Error('Original source development runtime changed.');
 // Electron may expose its internal bootstrap as require.main. Only loaded
 // CommonJS ancestry identifies this occurrence; source-app/package.json may
 // already select the next generation while the current parent is still busy.
 const seen=new Set<NodeModule>();
 for(let current:NodeModule|null|undefined=module;current&&!seen.has(current);current=current.parent){
  seen.add(current);
  const entry=current.filename;
  if(path.basename(entry)!=='main.js'||path.basename(path.dirname(entry))!=='electron')continue;
  const relative=path.relative(path.join(receipt.root,'watched-generations'),entry).split(path.sep);
  if(relative.length!==4||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(relative[0])||
     relative.slice(1).join('/')!=='desktop-app/electron/main.js')
   throw Error('Original watched development generation required.');
  for(let file=entry;file!==receipt.root;file=path.dirname(file)){
   const stat=fs.lstatSync(file);
   if(fs.realpathSync(file)!==file||stat.isSymbolicLink()||
      process.platform!=='win32'&&(stat.uid!==process.getuid?.()||(stat.mode&0o022)))
    throw Error('Development generation custody changed.');
  }
  if(!fs.existsSync(path.join(path.dirname(entry),'pipeline-controller-manifest.json')))
   throw Error('Executing development generation has no pipeline worker.');
  return path.dirname(entry);
 }
 throw Error('Executing watched development entry is unavailable.');
}
// A reused source slot may contain byte-identical worker payloads under a newer
// build header. Reopen only the ORIGINAL committed activation, never relabel it.
async function holdReusedDevelopmentController(candidate:ControllerCandidate,actual:ControllerCandidate['manifest'],root:string,executingRoot:string){
 if(!['darwin','win32'].includes(process.platform)||candidate.root!==root||
    JSON.stringify({...actual,sourceCommit:candidate.manifest.sourceCommit,createdAt:candidate.manifest.createdAt})!==JSON.stringify(candidate.manifest))
  throw Error('Source controller manifest changed.');
 const receipt=require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment();
 const stateRoot=path.join(receipt.profile,'pipelines'),selectionFile=path.join(stateRoot,'controller-selection.json'),catalogFile=path.join(stateRoot,'state.json');
 for(const file of [stateRoot,selectionFile,catalogFile]){
  const stat=fs.lstatSync(file);
  if(fs.realpathSync(file)!==file||stat.isSymbolicLink()||process.platform!=='win32'&&(stat.uid!==process.getuid?.()||(stat.mode&0o077)))throw Error('Private original source selection required.');
 }
 const authority=process.platform==='win32'?await holdPrivateFiles(receipt.profile,[selectionFile,catalogFile],receipt.profile):holdPosixFiles([selectionFile,catalogFile]);let physical:{assertCurrent():void;close():Promise<void>|void}|undefined,transferred=false;
 try{
  const selectionBytes=fs.readFileSync(selectionFile),catalogBytes=fs.readFileSync(catalogFile);
  const selected=boundedJson(selectionFile),catalog=boundedJson(catalogFile);authority.assertCurrent();
  const binding=selected.activation,pid=selected.occurrence?.pid,selectedRoot=selected.candidate?.root;
  const handoff=selected.handoff;
  const sourceGeneration=(value:unknown)=>{
   if(typeof value!=='string'||!path.isAbsolute(value)||path.normalize(value)!==value)return false;
   const parts=path.relative(receipt.root,value).split(path.sep);
   return parts.length===4&&parts[0]==='watched-generations'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(parts[1])&&parts[2]==='desktop-app'&&parts[3]==='electron';
  };
  const assertOriginalRoot=()=>{if(selectedRoot!==root){try{fs.lstatSync(selectedRoot);throw Error('Original source controller root is still present.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}};
  if(selected.version!==1||!sourceGeneration(root)||!sourceGeneration(selectedRoot)||
     selectedRoot!==root&&root!==executingRoot||
     JSON.stringify(validateManifest(selected.candidate.manifest))!==JSON.stringify(candidate.manifest))
   throw Error('Exact original source controller selection required.');
  const ready=selected.phase==='ready';
  if(ready){
   if(!Number.isSafeInteger(pid)||pid<2||typeof selected.occurrence?.birth!=='string'||!selected.occurrence.birth||
      !binding||binding.version!==1||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(binding.id||'')||
      binding.manifestSha256!==crypto.createHash('sha256').update(JSON.stringify(candidate.manifest)).digest('hex')||
      !/^[a-f0-9]{64}$/.test(binding.previousStateSha256||'')||JSON.stringify(catalog.controllerActivation)!==JSON.stringify(binding)||Object.prototype.hasOwnProperty.call(catalog,'controllerDrain'))
    throw Error('Exact original ready source controller activation required.');
  }else if(!['closed','installing'].includes(selected.phase)||selectedRoot!==root||handoff?.version!==1||
     !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(handoff.drainId||'')||
     !Number.isFinite(Date.parse(handoff.closedAt))||catalog.controllerDrain?.drainId!==handoff.drainId||
     catalog.controllerDrain.closedAt!==handoff.closedAt||
     handoff.stateSha256!==crypto.createHash('sha256').update(JSON.stringify(catalog)).digest('hex')){
   throw Error('Exact original closed source controller handoff required.');
  }
  const assertAuthority=()=>{
   authority.assertCurrent();assertOriginalRoot();
   if(!fs.readFileSync(selectionFile).equals(selectionBytes)||!fs.readFileSync(catalogFile).equals(catalogBytes))throw Error('Original source controller activation changed.');
   if(ready)try{process.kill(pid,0);throw Error('Original source controller still lives.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
  };
  assertAuthority();
  const members=[...actual.files.map(file=>path.join(root,file.path)),path.join(root,'pipeline-controller-manifest.json'),...(root===executingRoot?[path.join(root,'main.js')]:[])];
  const files=process.platform==='win32'?await holdPublicFiles(path.dirname(root),members):holdPosixFiles(members);
  physical=files;
  if(JSON.stringify(validateManifest(boundedJson(path.join(root,'pipeline-controller-manifest.json'))))!==JSON.stringify(actual))throw Error('Source controller manifest changed.');
  files.assertCurrent();verifyManifest(root,candidate.manifest,{nativeCustody:files});
  let admissionComplete=false,closed=false;
  const assertCurrent=()=>{if(closed)throw Error('Source controller custody closed.');files.assertCurrent();if(!admissionComplete)assertAuthority();};
  const result={assertCurrent,async completeAdmission(){assertCurrent();await authority.close();admissionComplete=true;},async close(){if(closed)return;closed=true;try{await files.close();}finally{if(!admissionComplete)await authority.close();}}};
  assertCurrent();transferred=true;return result;
 }finally{if(!transferred){try{await physical?.close();}finally{await authority.close();}}}
}

export async function holdDevelopmentControllerGenerationFiles(candidate:ControllerCandidate,developmentAuthority?:string,desktopDevStateRoot?:string) {
 const executingRoot=developmentAuthority??await developmentRoot(),root=fs.realpathSync(candidate.root);
 let selectionCustody: {assertCurrent():void;close():Promise<void>|void}|undefined;
 try {
  if(root!==executingRoot) {
   // A fresh source parent must reopen its exact original committed worker before
   // draining to today's generation. The saved private selection is authority for
   // this restore only; it cannot nominate a new source or an installed runtime.
   const profile=desktopDevStateRoot?path.dirname(desktopDevStateRoot):require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment().profile;
   const selectionFile=path.join(desktopDevStateRoot??path.join(profile,'pipelines'),'controller-selection.json');
   if(root!==path.resolve(candidate.root)||/(?:\.app\/Contents\/Resources|resources\/app(?:\.asar\.unpacked)?)\//i.test(root.replace(/\\/g,'/')))
    throw Error('Source restoration cannot adopt an installed controller.');
   if(process.platform==='win32')selectionCustody=await holdPrivateFiles(profile,[selectionFile],profile);
   else {
    for(const file of [path.dirname(selectionFile),selectionFile]) {
     const stat=fs.lstatSync(file);
     if(fs.realpathSync(file)!==file||stat.isSymbolicLink()||stat.uid!==process.getuid?.()||(stat.mode&0o077))
      throw Error('Private original source selection required.');
    }
    selectionCustody=holdPosixFiles([selectionFile]);
   }
   const selected=boundedJson(selectionFile) as {version?:number;phase?:string;candidate?:ControllerCandidate};
   if(selected.version!==1||!['ready','prepared','closed','installing'].includes(selected.phase||'')||
      selected.candidate?.root!==root||JSON.stringify(validateManifest(selected.candidate.manifest))!==JSON.stringify(validateManifest(candidate.manifest)))
    throw Error('Exact original source controller selection required.');
  }
  const actual=validateManifest(boundedJson(path.join(root,'pipeline-controller-manifest.json')));
  if(JSON.stringify(actual)!==JSON.stringify(candidate.manifest)){
   if(desktopDevStateRoot)throw Error('Desktop Dev controller manifest changed.');
   return await holdReusedDevelopmentController(candidate,actual,root,executingRoot);
  }
  const files=[...actual.files.map(file=>path.join(root,file.path)),path.join(root,'pipeline-controller-manifest.json'),...(root===executingRoot?[path.join(root,'main.js')]:[])];
  const custody=process.platform==='win32'
   ? await holdPublicFiles(path.dirname(root),files) as {assertCurrent():void;close():Promise<void>}
   : holdPosixFiles(files);
  try {selectionCustody?.assertCurrent();return custody;}
  catch(error){await custody.close();throw error;}
 } finally {await selectionCustody?.close();}
}

export function getDesktopDevControllerSource(stateRoot:string) {
 const {app}=require('electron') as typeof import('electron');
 if(!app||app.isPackaged||process.env.NODE_ENV!=='development'||process.env.AGLIT_DEV_COMPUTER_USE_ROOT)return undefined;
 if(stateRoot!==path.join(fs.realpathSync(app.getPath('userData')),'pipelines'))
  throw Error('Original Desktop Dev Pipeline profile required.');
 const entry=process.argv[1];
 if(!entry||!path.isAbsolute(entry)||path.basename(entry)!=='main.js')throw Error('Executing Desktop Dev entry is unavailable.');
 const root=path.dirname(entry);
 assertDesktopDevGeneration(root,root);
 return {getCandidate:async():Promise<ControllerCandidate>=>{
  const candidate={root,manifest:validateManifest(boundedJson(path.join(root,'pipeline-controller-manifest.json')))};
  await qualifyDesktopDevControllerCandidate(candidate,root,stateRoot);
  return candidate;
 }};
}

function assertDesktopDevGeneration(root:string,authorityRoot:string):void {
 const generations=path.resolve(authorityRoot,'../../..');
 const relative=path.relative(generations,root).split(path.sep);
 if(path.basename(generations)!=='generations'||relative.length!==3||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(relative[0])||
    relative.slice(1).join('/')!=='desktop-app/electron'||fs.realpathSync(root)!==root)
  throw Error('Original Desktop Dev generation required.');
}

export async function holdDesktopDevControllerGeneration(candidate:ControllerCandidate,authorityRoot:string,stateRoot:string) {
 assertDesktopDevGeneration(candidate.root,authorityRoot);
 return holdDevelopmentControllerGenerationFiles(candidate,authorityRoot,stateRoot);
}

export async function qualifyDesktopDevControllerCandidate(candidate:ControllerCandidate,launchRoot:string,stateRoot:string) {
 assertDesktopDevGeneration(candidate.root,launchRoot);
 const custody=await holdDesktopDevControllerGeneration(candidate,candidate.root,stateRoot);
 try{verifyManifest(candidate.root,candidate.manifest,{nativeCustody:custody});}finally{await custody.close();}
 return candidate.root;
}

export async function qualifyResidentControllerCandidate(candidate:ControllerCandidate,stateRoot:string,development:boolean) {
 const root=fs.realpathSync(candidate.root);
 if(root!==candidate.root)throw Error('Canonical Pipeline controller candidate required.');
 if(development){
  const receipt=require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment();
  if(!receipt||stateRoot!==path.join(receipt.profile,'pipelines'))throw Error('Original source Pipeline profile required.');
  const relative=path.relative(path.join(receipt.root,'watched-generations'),root).split(path.sep);
  if(relative.length!==3||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(relative[0])||relative.slice(1).join('/')!=='desktop-app/electron')
   throw Error('Same-profile watched Pipeline generation required.');
  const custody=await holdDevelopmentControllerGenerationFiles(candidate,root);
  try{verifyManifest(root,candidate.manifest,{nativeCustody:custody});}finally{await custody.close();}
 }else{
  const custody=await holdPackagedController(candidate,root);
  await custody.close();
 }
 return root;
}

export async function getDevelopmentControllerCandidate():Promise<ControllerCandidate> {
 const root=await developmentRoot();
 const candidate={root,manifest:validateManifest(boundedJson(path.join(root,'pipeline-controller-manifest.json')))};
 // No asynchronous boundary separates the verified root and this admission.
 const custody=await holdDevelopmentControllerGenerationFiles(candidate,root);
 try{verifyManifest(root,candidate.manifest,{nativeCustody:custody});return candidate;}
 finally{await custody.close();}
}
