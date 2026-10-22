'use strict';
// Retention metadata only: never an admission, provider, or execution grant.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs');
const windows=require('../../../scripts/deploy/pipeline-windows-private.cjs');
const windowsCustody=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
const root=()=>path.join(os.homedir(),'.aglit-ai','pipelines','device','controller-parents');
function filename(identity){return path.join(root(),identity.pid+'-'+crypto.createHash('sha256').update(identity.birth).digest('hex')+'.json');}
function read(file){
 const stat=fs.lstatSync(file);
 if(process.platform==='win32'){windows.admitPrivateDirectory(root());return JSON.parse(windows.heldPrivateBytes(file,32768).toString('utf8'));}
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>32768||
 typeof process.getuid==='function'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private controller parent retention record required');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function createControllerParentRetention(){
 const identity=nativeProcessIdentity(process.pid),file=filename(identity);
 async function record(value){
  if(process.platform==='win32')await windows.ensurePrivateDirectory(root());
  else fs.mkdirSync(root(),{recursive:true,mode:0o700});
  const stat=fs.lstatSync(root());if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(root())!==root()||
   typeof process.getuid==='function'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private controller retention directory required');
  const temporary=file+'.'+crypto.randomUUID()+'.tmp',bytes=Buffer.from(JSON.stringify({version:1,parent:identity,...value}));
  if(process.platform==='win32')windowsCustody.writePrivateWindowsFile(temporary,bytes);
  else {const fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
  fs.renameSync(temporary,file);
  if(process.platform==='win32'&&!windows.heldPrivateBytes(file,32768).equals(bytes))throw Error('Native retention record differs');
 }
 return {
  retain(worker){return record({phase:'held',worker:worker||null});},
  close(){return record({phase:'closed'});}
 };
}
function controllerParentRetainsGeneration(pid){
 let identity;try{identity=nativeProcessIdentity(pid);}catch{return true;}
 // Missing native birth is unknown custody, not a hashable record identity.
 if(typeof identity.birth!=='string'||!identity.birth)return true;
 const file=filename(identity);
 let value;try{value=read(file);}catch(error){if(error.code==='ENOENT')return false;return true;}
 if(value.version!==1||value.parent?.pid!==identity.pid||value.parent?.birth!==identity.birth)return true;
 // The parent writes closed only after owner-free SQL shutdown AND actual child
 // close. An absent/crashed child does not independently prove command closure.
 return value.phase!=='closed';
}
module.exports={createControllerParentRetention,controllerParentRetainsGeneration};
