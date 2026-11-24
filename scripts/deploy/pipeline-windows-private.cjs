'use strict';
// Native build custody; POSIX mode bits do not describe an NTFS ACL.
const fs=require('node:fs'),path=require('node:path');
const custody=require('./customer-controller-windows-custody.cjs');
function nativeDirectory(file){
 if(process.platform!=='win32'||typeof file!=='string'||file.length>4096||! /^[A-Za-z]:\\/.test(file)||path.resolve(file)!==file||/[\x00-\x1f\x7f]/.test(file))throw Error('Canonical native Pipeline directory required');
 return file;
}
async function ensurePrivateDirectory(file,authorize=async()=>{}){
 nativeDirectory(file);if(typeof authorize!=='function')throw Error('Pipeline directory authorization required');
 if(fs.existsSync(file)){await authorize();await custody.admitOrProtectEmptyPrivateWindowsDirectoryAsync(file);return;}
 const missing=[];let parent=file;
 while(!fs.existsSync(parent)){missing.push(parent);const next=path.dirname(parent);if(next===parent)throw Error('Existing native Pipeline parent required');parent=next;}
 for(const child of missing.reverse()){
  await authorize();
  if(fs.existsSync(child))await custody.admitPrivateWindowsDirectoryAsync(child);
  else await custody.createPrivateWindowsChildAsync(parent,child);
  parent=child;
 }
}
function createExclusiveDirectory(file){
 nativeDirectory(file);
 if(fs.existsSync(file))throw Object.assign(Error('Original Pipeline directory already exists'),{code:'EEXIST'});
 return custody.createPrivateWindowsChild(path.dirname(file),file);
}
module.exports={ensurePrivateDirectory,createExclusiveDirectory,writePrivateBytes:(file,bytes)=>custody.writePrivateWindowsFile(file,bytes),admitPrivateDirectory:file=>custody.admitWindowsDirectory(nativeDirectory(file),true),admitPrivateDirectoryAsync:file=>custody.admitPrivateWindowsDirectoryAsync(nativeDirectory(file)),heldPrivateBytesAsync:(file,maximum)=>custody.heldPrivateWindowsBytesAsync(file,maximum),heldPrivateBytes:(file,maximum)=>custody.heldPrivateWindowsBytes(file,maximum)};
