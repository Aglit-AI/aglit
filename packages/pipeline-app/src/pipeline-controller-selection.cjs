'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const windows=require('../../../scripts/deploy/pipeline-windows-private.cjs');
const native=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
const maximum=2*1024*1024;
function createControllerSelection(file){
 file=path.resolve(file);const parent=path.dirname(file);
 function bytes(){
  const s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>maximum)throw Error('Private bounded controller selection required');
  if(process.platform==='win32'){windows.admitPrivateDirectory(parent);return windows.heldPrivateBytes(file,maximum);}
  if(s.uid!==process.getuid()||(s.mode&0o077))throw Error('Private controller selection owner required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{const held=fs.fstatSync(fd);if(held.dev!==s.dev||held.ino!==s.ino||held.size!==s.size)throw Error('Controller selection changed');return fs.readFileSync(fd);}finally{fs.closeSync(fd);}
 }
 return {
  read(){const selected=JSON.parse(bytes().toString('utf8'));if(selected.version!==1||!selected.candidate)throw Error('Installed controller selection unavailable');return selected;},
  exists:()=>fs.existsSync(file),
  async write(value,expected){
   const data=Buffer.from(JSON.stringify(value));if(data.length>maximum)throw Error('Controller selection exceeds receipt bound');
   if(process.platform==='win32')await windows.ensurePrivateDirectory(parent);
   else fs.mkdirSync(parent,{recursive:true,mode:0o700});
   const stat=fs.lstatSync(parent);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(parent)!==parent||
    process.platform!=='win32'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private controller selection directory required');
   let previous;try{previous=bytes();}catch(error){if(error.code!=='ENOENT')throw error;}
   if(expected&&(!previous||!previous.equals(expected)))throw Error('Original prepared controller selection changed');
   const temporary=file+'.'+crypto.randomUUID()+'.tmp';
   if(process.platform==='win32')native.writePrivateWindowsFile(temporary,data);
   else{const fd=fs.openSync(temporary,'wx',0o600);try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
   let actual;try{actual=bytes();}catch(error){if(error.code!=='ENOENT')throw error;}
   if(Boolean(previous)!==Boolean(actual)||previous&&!previous.equals(actual))throw Error('Controller selection changed before commit');
   fs.renameSync(temporary,file);
   if(process.platform==='win32'){if(!bytes().equals(data))throw Error('Native controller selection differs');}
   else{const fd=fs.openSync(parent,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
  },
 };
}
module.exports={createControllerSelection};
