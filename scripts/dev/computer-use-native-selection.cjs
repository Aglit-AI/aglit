'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function need(v,message='Original private native selection required'){if(!v)throw Error(message);}
function privateDirectory(root){const s=fs.lstatSync(root);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(root)===root&&(!process.getuid||(s.uid===process.getuid()&&!(s.mode&0o077))));}
function privateBytes(file,bound=16384){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{const s=fs.fstatSync(fd),named=fs.lstatSync(file);need(s.isFile()&&!named.isSymbolicLink()&&s.nlink===1&&s.size<=bound&&fs.realpathSync(file)===file&&(!process.getuid||(s.uid===process.getuid()&&!(s.mode&0o077))));
  const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd),now=fs.lstatSync(file);
  need(['dev','ino','mode','uid','nlink','size','mtimeMs','ctimeMs'].every(k=>s[k]===named[k]&&s[k]===after[k]&&s[k]===now[k]));return bytes;
 }finally{fs.closeSync(fd);}
}
function withNativeSelection(root,operation){
 privateDirectory(root);
 const lock=path.join(root,'.native-selection.lock');
 try{fs.mkdirSync(lock,{mode:0o700});}catch(error){if(error.code==='EEXIST')throw Error('Native selection is held or requires original-owner recovery');throw error;}
 const owner=path.join(lock,'owner.json'),bytes=Buffer.from(JSON.stringify({pid:process.pid,token:crypto.randomUUID()}));
 try{fs.writeFileSync(owner,bytes,{flag:'wx',mode:0o600});const result=operation();need(!result||typeof result.then!=='function','Native selection critical sections must be synchronous and short');return result;}
 finally{need(privateBytes(owner).equals(bytes),'Native selection owner changed');fs.unlinkSync(owner);fs.rmdirSync(lock);}
}
function readSelection(root){privateDirectory(root);const bytes=privateBytes(path.join(root,'installation.json'));return {bytes,sha256:sha(bytes),receipt:JSON.parse(bytes)};}
function assertReceipt(root,receipt){const actual=readSelection(root);need(JSON.stringify(actual.receipt)===JSON.stringify(receipt),'Original executable receipt changed; restart its observer normally');return actual;}
function alive(pid){need(Number.isSafeInteger(pid)&&pid>1);try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}}
function assertNoLaunch(root){
 const file=path.join(root,'.native-launch.json');let bytes;
 try{bytes=privateBytes(file);}catch(error){if(error.code==='ENOENT')return;throw error;}
 const owner=JSON.parse(bytes);need(owner.kind==='aglit-source-native-launch-v1'&&typeof owner.token==='string'&&/^[a-f0-9]{64}$/.test(owner.receiptSHA256||''));
 if(alive(owner.pid))throw Object.assign(Error('Original source launcher is still admitted; preserve its native process'),{code:'AGLIT_NATIVE_LAUNCH_BUSY'});
}
// Launch Services is asynchronous. A PID-owned ticket covers the gap between
// spawn admission and the native PID appearing without holding the selection lock.
function admitNativeLaunch(root,receipt,launch){
 return withNativeSelection(root,()=>{
  const selection=assertReceipt(root,receipt);assertNoLaunch(root);
  const file=path.join(root,'.native-launch.json'),bytes=Buffer.from(JSON.stringify({kind:'aglit-source-native-launch-v1',pid:process.pid,token:crypto.randomUUID(),receiptSHA256:selection.sha256}));
  fs.writeFileSync(file,bytes,{mode:0o600});
  const release=()=>{try{withNativeSelection(root,()=>{if(privateBytes(file).equals(bytes))fs.unlinkSync(file);});}catch{/* Unknown owner remains blocking. */}};
  try{const child=launch();process.once('exit',release);return child;}catch(error){if(privateBytes(file).equals(bytes))fs.unlinkSync(file);throw error;}
 });
}
module.exports={withNativeSelection,readSelection,assertReceipt,privateBytes,privateDirectory,assertNoLaunch,admitNativeLaunch,sha};
