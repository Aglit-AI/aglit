'use strict';
// Reusable compiler outputs only. The existing profile watcher remains the owner;
// account/profile state and installed native applications are never modified.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const need=(v,m)=>{if(!v)throw Error(m);};
function directory(p){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.uid===process.getuid(),'Owned real generation directory required');return s;}
function json(p){const s=fs.lstatSync(p);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&s.size<=1048576,'Private bounded generation control required');return JSON.parse(fs.readFileSync(p,'utf8'));}
function owner(root,source){directory(root);const v=json(path.join(root,'source-watch.json'));need(v.pid===process.pid&&v.source===source,'Original profile watcher must own generation allocation');}
// Three fixed slots: the serving app, the Pipeline controller (which keeps
// running from the generation that installed it until its own verified
// handoff, so it can pin an older slot than the serving app), and the next
// candidate. With two, a pinned controller left no slot for any new build.
function slots(root){return [0,1,2].map(i=>{const h=crypto.createHash('sha256').update(root+'\0aglit-watched-slot-v1\0'+i).digest('hex');return path.join(root,'watched-generations',h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32));});}
function controllerSelected(root,payload){
 need(typeof root==='string'&&path.isAbsolute(root)&&path.normalize(root)===root&&path.dirname(payload)===path.join(root,'watched-generations')&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(path.basename(payload)),'Original source generation scope required');
 const parent=path.join(root,'profile','pipelines'),file=path.join(parent,'controller-selection.json');
 for(const directory of [root,path.join(root,'profile'),parent]){
  let stat;try{stat=fs.lstatSync(directory);}catch(error){if(error.code==='ENOENT')throw Error('Original controller selection ancestry unavailable');throw error;}
  need(stat.isDirectory()&&!stat.isSymbolicLink()&&fs.realpathSync(directory)===directory&&(process.platform==='win32'||stat.uid===process.getuid()&&!(stat.mode&0o077)),'Private original controller selection directory required');
 }
 try{fs.lstatSync(file);}catch(error){if(error.code==='ENOENT'){
  if(process.platform==='win32')require('../deploy/pipeline-windows-private.cjs').admitPrivateDirectory(parent);
  return false;
 }throw error;}
 // The observer performs the existing native private-file/ACL admission on
 // Windows. This never runs a PowerShell inventory on Electron's main thread.
 const selection=require('../../packages/pipeline-app/src/pipeline-controller-selection.cjs').createControllerSelection(file).read();
 need(selection.version===1&&['ready','prepared','closed','installing'].includes(selection.phase),'Known controller selection phase required');
 const candidates=[selection.candidate,...(selection.previous!==undefined?[selection.previous]:[])];
 let retained=false;
 for(const candidate of candidates){
  need(candidate&&Object.keys(candidate).sort().join(',')==='manifest,root'&&typeof candidate.root==='string'&&path.isAbsolute(candidate.root)&&path.normalize(candidate.root)===candidate.root,'Exact original controller candidate required');
  const parts=path.relative(root,candidate.root).split(path.sep);
  need(parts.length===4&&parts[0]==='watched-generations'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(parts[1])&&parts[2]==='desktop-app'&&parts[3]==='electron','Same-profile controller generation required');
  const manifest=require('../../packages/pipeline-app/src/pipeline-controller-manifest.cjs').validateManifest(candidate.manifest);
  for(const row of manifest.files)need(typeof row.path==='string'&&!row.path.includes('\\')&&!path.posix.isAbsolute(row.path)&&row.path.split('/').every(part=>part&&part!=='.'&&part!=='..'),'Relative controller manifest member required');
  if(path.dirname(path.dirname(candidate.root))===payload)retained=true;
 }
 return retained;
}
function selected(root,directory){
 if(controllerSelected(root,directory))return true;
 const files=[path.join(root,'source-app/package.json'),...fs.readdirSync(root).filter(n=>n.endsWith('.json')).map(n=>path.join(root,n))];
 need(fs.existsSync(files[0]),'Original source application selection unavailable');
 const entry=json(files[0]).main;need(typeof entry==='string'&&path.isAbsolute(entry),'Canonical source entry selection required');
 for(const file of files){const v=JSON.stringify(json(file));if(v.includes(directory.replaceAll('\\','\\\\')))return true;}
 return false;
}
function nativeClosed(directory){
 const options={encoding:'utf8',timeout:45000,maxBuffer:64*1024*1024,stdio:['ignore','pipe','pipe']};
 const ps=spawnSync('/bin/ps',['-axo','pid=,args='],options);
 const open=spawnSync('/usr/sbin/lsof',['-nP','-Fpn'],options);
 for(const v of [ps,open])need(!v.error&&!v.signal&&v.status===0&&!v.stderr,'Complete native generation inventory required');
 need(!ps.stdout.includes(directory)&&!open.stdout.includes(directory),'Generation still has native references');
}
function original(root,p,source){
 const s=directory(p),v=json(path.join(p,'.generation-slot.json'));
 need(v.kind==='aglit-computer-use-generation-slot-v1'&&v.root===root&&v.directory===p&&v.source===source&&v.uid===process.getuid()&&v.inode===s.ino&&v.birth===s.birthtimeMs,'Original generation slot custody required');
 if(v.pid!==process.pid){try{process.kill(v.pid,0);throw Error('Original generation producer remains alive');}catch(e){if(e.code!=='ESRCH')throw e;}}
 return v;
}
function retire(root,p,source){owner(root,source);need(slots(root).includes(p),'Only a fixed generation slot may retire');original(root,p,source);need(!selected(root,p),'Selected source generation preserved');nativeClosed(p);owner(root,source);original(root,p,source);need(!selected(root,p),'Source selection changed');fs.rmSync(p,{recursive:true});}
function allocate(root,source,serving){
 need(process.platform==='darwin','Native Mac generation slots required');owner(root,source);
 need(serving&&Object.keys(serving).sort().join(',')==='pid,sourceEntry'&&((serving.pid===null&&serving.sourceEntry===null)||(Number.isSafeInteger(serving.pid)&&serving.pid>1&&typeof serving.sourceEntry==='string'&&path.isAbsolute(serving.sourceEntry))),'Fresh original serving-source observation required');
 const base=path.join(root,'watched-generations');fs.mkdirSync(base,{recursive:true,mode:0o700});directory(base);
 const reasons=[];
 for(const p of slots(root)){
  if(serving.sourceEntry&&(serving.sourceEntry===p||serving.sourceEntry.startsWith(p+path.sep))){reasons.push(path.basename(p).slice(0,8)+': serving');continue;}
  if(fs.existsSync(p)){try{retire(root,p,source);}catch(error){reasons.push(path.basename(p).slice(0,8)+': '+error.message);continue;}}
  owner(root,source);fs.mkdirSync(p,{mode:0o700});const s=directory(p);
  fs.writeFileSync(path.join(p,'.generation-slot.json'),JSON.stringify({kind:'aglit-computer-use-generation-slot-v1',root,directory:p,source,uid:process.getuid(),pid:process.pid,inode:s.ino,birth:s.birthtimeMs})+'\n',{flag:'wx',mode:0o600});return p;
 }
 throw Error('Every reusable source-generation slot is selected, active or uncertain; no additional copy allocated ('+reasons.join('; ')+')');
}
module.exports={allocate,retire,slots,selected,controllerSelected,nativeClosed};
