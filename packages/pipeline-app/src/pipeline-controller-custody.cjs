'use strict';
// Retention metadata only: never an admission, provider, or execution grant.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const windowsProcess=require('./windows-process-native.cjs');
const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs');
const windows=require('../../../scripts/deploy/pipeline-windows-private.cjs');
const windowsCustody=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
// Windows rename over an open file fails transiently (EPERM/EACCES/EBUSY) while
// antivirus, indexers or our own readers hold a handle. Retry briefly, then remove
// the temporary file so failed writes do not accumulate.
function replaceFileSync(temporary,file){
 for(let attempt=0;;attempt++){
  try{fs.renameSync(temporary,file);return;}
  catch(error){
   if(process.platform==='win32'&&['EPERM','EACCES','EBUSY'].includes(error.code)&&attempt<20){
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25*(attempt+1));continue;
   }
   try{fs.unlinkSync(temporary);}catch{}
   throw error;
  }
 }
}
// Shared record set read by the runtime generation guard (controllerParentRetainsGeneration).
// It is also the production Computer Use profile's own state root.
const root=()=>path.join(os.homedir(),'.aglit-ai','pipelines','device','controller-parents');
// Each profile's activation recovery proves its prior parents closed from
// <stateRoot>/controller-parents. For production that is the shared root above.
const profileRoot=stateRoot=>stateRoot?path.join(path.resolve(stateRoot),'controller-parents'):root();
const recordName=identity=>identity.pid+'-'+crypto.createHash('sha256').update(identity.birth).digest('hex')+'.json';
function filename(identity,directory=root()){return path.join(directory,recordName(identity));}
async function read(file){
 const stat=fs.lstatSync(file);
 if(process.platform==='win32'){
  await windowsCustody.admitPrivateWindowsDirectoryAsync(root());
  return JSON.parse((await windowsCustody.heldPrivateWindowsBytesAsync(file,32768)).toString('utf8'));
 }
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>32768||
 typeof process.getuid==='function'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private controller parent retention record required');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
async function writeRecord(directory,identity,value){
 if(process.platform==='win32')await windows.ensurePrivateDirectory(directory);
 else fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(directory)!==directory||
  typeof process.getuid==='function'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private controller retention directory required');
 const file=filename(identity,directory),temporary=file+'.'+crypto.randomUUID()+'.tmp',bytes=Buffer.from(JSON.stringify({version:1,parent:identity,...value}));
 if(process.platform==='win32')await windowsCustody.writePrivateWindowsFileAsync(temporary,bytes);
 else {const fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
 replaceFileSync(temporary,file);
 if(process.platform==='win32'&&!(await windowsCustody.heldPrivateWindowsBytesAsync(file,32768)).equals(bytes))throw Error('Native retention record differs');
}
/** Writes this parent's record under the profile it serves AND the shared root.
 * Held reaches the shared generation guard first; closed reaches it last, so a
 * partial write always leaves the more conservative record visible there. */
function createControllerParentRetention({stateRoot}={}){
 const identity=nativeProcessIdentity(process.pid),shared=root(),own=profileRoot(stateRoot);
 const directories=own===shared?[shared]:[shared,own];
 async function record(value){
  for(const directory of value.phase==='closed'?[...directories].reverse():directories)await writeRecord(directory,identity,value);
 }
 return {
  directory:own,
  retain(worker){return record({phase:'held',worker:worker||null});},
  close(){return record({phase:'closed'});}
 };
}
function deadParentRetainsGeneration(pid){
 const absent=()=>{try{process.kill(pid,0);return false;}catch(error){return error.code==='ESRCH';}};
 if(!absent())return true;
 const directory=root();let before;
 try{before=fs.lstatSync(directory);}catch(error){return error.code==='ENOENT'?!absent():true;}
 const held=[];
 const privateDirectory=stat=>stat.isDirectory()&&!stat.isSymbolicLink()&&fs.realpathSync(directory)===directory&&
  stat.uid===process.getuid()&&!(stat.mode&0o077);
 const stamp=stat=>[stat.dev,stat.ino,stat.uid,stat.mode,stat.nlink,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
 try{
  if(!privateDirectory(before))return true;
  const names=fs.readdirSync(directory).sort();if(names.length>4096)return true;
  for(const name of names.filter(name=>name.startsWith(pid+'-'))){
   if(!new RegExp('^'+pid+'-[a-f0-9]{64}\\.json$').test(name))return true;
   const file=path.join(directory,name),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
   const record={file,fd};held.push(record);const stat=fs.fstatSync(fd);
   if(!stat.isFile()||stat.nlink!==1||stat.size>32768||stat.uid!==process.getuid()||(stat.mode&0o077))return true;
   record.stamp=stamp(stat);const bytes=Buffer.alloc(32769),size=fs.readSync(fd,bytes,0,bytes.length,0);
   if(size!==stat.size)return true;record.bytes=bytes.subarray(0,size);const value=JSON.parse(record.bytes),parent=value.parent;
   if(value.version!==1||parent?.pid!==pid||typeof parent.birth!=='string'||!parent.birth||
    parent.birth.length>96||/[\x00-\x1f\x7f]/.test(parent.birth)||
    Object.keys(parent).sort().join(',')!=='birth,pid'||filename(parent)!==file||
    Object.keys(value).sort().join(',')!=='parent,phase,version'||value.phase!=='closed')return true;
  }
  const after=fs.lstatSync(directory);
  if(!privateDirectory(after)||stamp(before)!==stamp(after)||
   JSON.stringify(names)!==JSON.stringify(fs.readdirSync(directory).sort()))return true;
  for(const record of held){
   const bytes=Buffer.alloc(record.bytes.length+1),size=fs.readSync(record.fd,bytes,0,bytes.length,0);
   if(stamp(fs.fstatSync(record.fd))!==record.stamp||stamp(fs.lstatSync(record.file))!==record.stamp||
    size!==record.bytes.length||!bytes.subarray(0,size).equals(record.bytes))return true;
  }
  const final=fs.lstatSync(directory);
  if(!privateDirectory(final)||stamp(before)!==stamp(final)||
   JSON.stringify(names)!==JSON.stringify(fs.readdirSync(directory).sort()))return true;
 }catch{return true;}
 finally{for(const record of held)fs.closeSync(record.fd);}
 return !absent();
}
async function controllerParentRetainsGeneration(pid){
 if(!Number.isSafeInteger(pid)||pid<=0)return true;
 let identity;
 try{
  if(process.platform==='win32'){
   // Same native helper and birth format as the writer, without blocking the supervisor.
   const row=await windowsProcess.processInfoAsync(pid);
   identity={pid,birth:row.alive?row.birth:null};
  } else identity=nativeProcessIdentity(pid);
 }catch{return true;}
 // An absent parent can still retain detached work in its historical record.
 // Clear only this guard after native absence and no held/unknown exact-PID record.
 if(typeof identity.birth!=='string'||!identity.birth)return process.platform==='darwin'?deadParentRetainsGeneration(pid):true;
 const file=filename(identity);
 let value;try{value=await read(file);}catch(error){if(error.code==='ENOENT')return false;return true;}
 if(value.version!==1||value.parent?.pid!==identity.pid||value.parent?.birth!==identity.birth)return true;
 // The parent writes closed only after owner-free SQL shutdown AND actual child
 // close. An absent/crashed child does not independently prove command closure.
 return value.phase!=='closed';
}
module.exports={createControllerParentRetention,controllerParentRetainsGeneration,sharedControllerParentRoot:root,profileControllerParentRoot:profileRoot};
