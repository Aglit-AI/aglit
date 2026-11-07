import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {ControllerCandidate} from '@aglit-ai/pipeline-app/controller-supervisor';
import {validateManifest,verifyManifest} from '@aglit-ai/pipeline-app/controller-manifest';
const {holdPublicFiles}=require('../deploy/runtime-release-windows-custody.cjs');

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
/** Re-admits only this process's real packaged resources, never env or Git HEAD. */
export async function holdInstalledControllerCandidate(candidate:ControllerCandidate) {
 const root=installedRoot();
 if(path.resolve(candidate.root)!==root)throw Error('Installed native custody cannot admit another controller source.');
 const actual=validateManifest(boundedJson(path.join(root,'pipeline-controller-manifest.json')));
 if(JSON.stringify(actual)!==JSON.stringify(candidate.manifest))throw Error('Installed controller manifest changed.');
 const files=[...actual.files.map(file=>path.join(root,file.path)),path.join(root,'pipeline-controller-manifest.json'),path.join(root,'..','build-info.json')];
 if(process.platform==='win32')return await holdPublicFiles(path.dirname(root),files) as {assertCurrent():void;close():Promise<void>};
 return holdPosixFiles(files);
}
export async function getInstalledControllerCandidate():Promise<ControllerCandidate> {
 const root=installedRoot(),manifestFile=path.join(root,'pipeline-controller-manifest.json');
 const manifest=validateManifest(boundedJson(manifestFile)),candidate={root,manifest};
 const custody=await holdInstalledControllerCandidate(candidate);
 try{
  const info=boundedJson(path.join(root,'..','build-info.json')) as {gitCommit?:unknown;dirty?:unknown;files?:{path:string;sha256:string;bytes:number}[]};
  if(info.dirty!==false||info.gitCommit!==manifest.sourceCommit||!Array.isArray(info.files))throw Error('Installed controller source differs from its native build receipt.');
  const manifestBytes=fs.readFileSync(manifestFile),manifestRow=info.files.find(file=>file.path.replace(/\\/g,'/')==='electron/pipeline-controller-manifest.json');
  if(!manifestRow||manifestRow.bytes!==manifestBytes.length||manifestRow.sha256!==crypto.createHash('sha256').update(manifestBytes).digest('hex'))throw Error('Installed controller manifest is absent from its native build receipt.');
  for(const file of manifest.files){const row=info.files.find(record=>record.path.replace(/\\/g,'/')==='electron/'+file.path);
   if(!row||row.sha256!==file.sha256||row.bytes!==file.size)throw Error('Installed worker closure differs from its native build receipt.');
  }
  verifyManifest(root,manifest,{nativeCustody:custody});return candidate;
 }finally{await custody.close();}
}


export async function holdControllerGenerationFiles(candidate:ControllerCandidate) {
 if(process.platform==='win32')return holdInstalledControllerCandidate(candidate);
 const manifest=validateManifest(candidate.manifest);
 return holdPosixFiles(manifest.files.map(file=>path.join(candidate.root,file.path)));
}

/** Source Dev uses the same separate scheduler process, but its own profile and
 * compiled worker closure. It cannot adopt installed release state or grants. */
function developmentRoot(): string {
 const {app}=require('electron') as typeof import('electron');
 const receipt=require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment();
 if(!app||app.isPackaged||process.env.NODE_ENV!=='development'||!receipt||
    fs.realpathSync(process.execPath)!==receipt.executable||
    crypto.createHash('sha256').update(fs.readFileSync(receipt.executable)).digest('hex')!==receipt.sha256)
  throw Error('Original source development runtime required.');
 return installedRoot();
}
export async function holdDevelopmentControllerGenerationFiles(candidate:ControllerCandidate) {
 const root=developmentRoot();
 if(path.resolve(candidate.root)!==root)throw Error('Source controller must belong to the executing Dev generation.');
 const actual=validateManifest(boundedJson(path.join(root,'pipeline-controller-manifest.json')));
 if(JSON.stringify(actual)!==JSON.stringify(candidate.manifest))throw Error('Source controller manifest changed.');
 const files=[...actual.files.map(file=>path.join(root,file.path)),path.join(root,'pipeline-controller-manifest.json')];
 if(process.platform==='win32')return await holdPublicFiles(path.dirname(root),files) as {assertCurrent():void;close():Promise<void>};
 return holdPosixFiles(files);
}
export async function getDevelopmentControllerCandidate():Promise<ControllerCandidate> {
 const root=developmentRoot();
 const candidate={root,manifest:validateManifest(boundedJson(path.join(root,'pipeline-controller-manifest.json')))};
 const custody=await holdDevelopmentControllerGenerationFiles(candidate);
 try{verifyManifest(root,candidate.manifest,{nativeCustody:custody});return candidate;}
 finally{await custody.close();}
}
