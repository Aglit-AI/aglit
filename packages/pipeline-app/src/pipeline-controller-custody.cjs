'use strict';
// Retention metadata only: never an admission, provider, or execution grant.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs');
const root=()=>path.join(os.homedir(),'.aglit-ai','pipelines','device','controller-parents');
function filename(identity){return path.join(root(),identity.pid+'-'+crypto.createHash('sha256').update(identity.birth).digest('hex')+'.json');}
function read(file){
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>32768||
 typeof process.getuid==='function'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private controller parent retention record required');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function createControllerParentRetention(){
 const identity=nativeProcessIdentity(process.pid),file=filename(identity);
 function record(value){
  fs.mkdirSync(root(),{recursive:true,mode:0o700});
  const stat=fs.lstatSync(root());if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(root())!==root()||
   typeof process.getuid==='function'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private controller retention directory required');
  const temporary=file+'.'+crypto.randomUUID()+'.tmp',fd=fs.openSync(temporary,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify({version:1,parent:identity,...value}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(temporary,file);
 }
 return {
  retain(worker){record({phase:'held',worker:worker||null});},
  close(){record({phase:'closed'});}
 };
}
function controllerParentRetainsGeneration(pid){
 let identity;try{identity=nativeProcessIdentity(pid);}catch{return true;}
 const file=filename(identity);
 let value;try{value=read(file);}catch(error){if(error.code==='ENOENT')return false;return true;}
 if(value.version!==1||value.parent?.pid!==identity.pid||value.parent?.birth!==identity.birth)return true;
 // The parent writes closed only after owner-free SQL shutdown AND actual child
 // close. An absent/crashed child does not independently prove command closure.
 return value.phase!=='closed';
}
module.exports={createControllerParentRetention,controllerParentRetainsGeneration};
