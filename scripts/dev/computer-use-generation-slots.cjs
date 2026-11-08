'use strict';
// Reusable compiler outputs only. The existing profile watcher remains the owner;
// account/profile state and installed native applications are never modified.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const need=(v,m)=>{if(!v)throw Error(m);};
function directory(p){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.uid===process.getuid(),'Owned real generation directory required');return s;}
function json(p){const s=fs.lstatSync(p);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&s.size<=1048576,'Private bounded generation control required');return JSON.parse(fs.readFileSync(p,'utf8'));}
function owner(root,source){directory(root);const v=json(path.join(root,'source-watch.json'));need(v.pid===process.pid&&v.source===source,'Original profile watcher must own generation allocation');}
function slots(root){return [0,1].map(i=>{const h=crypto.createHash('sha256').update(root+'\0aglit-watched-slot-v1\0'+i).digest('hex');return path.join(root,'watched-generations',h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32));});}
function selected(root,directory){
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
 for(const p of slots(root)){
  if(serving.sourceEntry&&(serving.sourceEntry===p||serving.sourceEntry.startsWith(p+path.sep)))continue;
  if(fs.existsSync(p)){try{retire(root,p,source);}catch{continue;}}
  owner(root,source);fs.mkdirSync(p,{mode:0o700});const s=directory(p);
  fs.writeFileSync(path.join(p,'.generation-slot.json'),JSON.stringify({kind:'aglit-computer-use-generation-slot-v1',root,directory:p,source,uid:process.getuid(),pid:process.pid,inode:s.ino,birth:s.birthtimeMs})+'\n',{flag:'wx',mode:0o600});return p;
 }
 throw Error('Both reusable source-generation slots are selected, active or uncertain; no additional copy allocated');
}
module.exports={allocate,retire,slots,selected,nativeClosed};
