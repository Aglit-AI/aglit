'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const relative='assets/icons/icon.icns',maximum=4*1024*1024;
const stamp=s=>[s.dev,s.ino,s.size,s.uid,s.mode,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
function git(repo,args){return execFileSync('git',['-C',repo,...args],{stdio:['ignore','pipe','ignore'],maxBuffer:maximum,timeout:30000});}
function original(repo,source){
 if(typeof repo!=='string'||!path.isAbsolute(repo)||path.resolve(repo)!==repo||fs.realpathSync(repo)!==repo||! /^[a-f0-9]{40}$/.test(source)||git(repo,['rev-parse','HEAD']).toString().trim()!==source)throw Error('Original frozen Host icon source required');
}
function read(file){
 const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||![0,process.getuid()].includes(before.uid)||before.mode&0o022||before.size<8||before.size>maximum||fs.realpathSync(file)!==file)throw Error('Canonical Host icon file required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const held=fs.fstatSync(fd);if(stamp(held)!==stamp(before))throw Error('Host icon changed');const bytes=fs.readFileSync(fd);if(bytes.length!==before.size||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))throw Error('Host icon changed');return{bytes,stamp:stamp(before)};}finally{fs.closeSync(fd);}
}
/** Only this committed public leaf is added to the existing sparse source. */
function materializeMacAppIcon(repo,source){
 original(repo,source);const file=path.join(repo,relative);
 let missing=false;try{fs.lstatSync(file);}catch(error){if(error.code!=='ENOENT')throw error;missing=true;}
 if(missing){
  for(const parent of [path.join(repo,'assets'),path.join(repo,'assets/icons')]){try{const st=fs.lstatSync(parent);if(!st.isDirectory()||st.isSymbolicLink()||![0,process.getuid()].includes(st.uid)||st.mode&0o022||fs.realpathSync(parent)!==parent)throw Error('Original Host icon parents required');}catch(error){if(error.code!=='ENOENT')throw error;}}
  if(git(repo,['status','--porcelain']).length||git(repo,['config','--bool','core.sparseCheckout']).toString().trim()!=='true'||git(repo,['config','--bool','core.sparseCheckoutCone']).toString().trim()!=='false')throw Error('Clean original sparse Host icon source required');
  const expected=git(repo,['show',source+':'+relative]);if(expected.length<8||expected.length>maximum||expected.toString('ascii',0,4)!=='icns'||expected.readUInt32BE(4)!==expected.length)throw Error('Committed Host ICNS required');
  git(repo,['sparse-checkout','add','--no-cone','/'+relative]);original(repo,source);
 }
 return admitMacAppIcon(repo,source);
}
function admitMacAppIcon(repo,source){
 original(repo,source);const file=path.join(repo,relative),expected=git(repo,['show',source+':'+relative]),input=read(file);
 if(expected.length<8||expected.toString('ascii',0,4)!=='icns'||expected.readUInt32BE(4)!==expected.length||!input.bytes.equals(expected))throw Error('Host icon differs from committed source');
 const verify=()=>{original(repo,source);const current=read(file);if(current.stamp!==input.stamp||!current.bytes.equals(expected))throw Error('Admitted Host icon changed');};
 return Object.freeze({file,verify,async verifyResolved(packager){verify();if(await packager.getIconPath()!==file)throw Error('Builder did not select admitted Host icon');verify();},verifyCopied(app){verify();const plist=path.join(app,'Contents/Info.plist'),info=read(plist);const selected=execFileSync('/usr/bin/plutil',['-extract','CFBundleIconFile','raw','-o','-',plist],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:10000,maxBuffer:4096}).trim();if(selected!=='icon.icns'||!read(plist).bytes.equals(info.bytes)||!read(path.join(app,'Contents/Resources',selected)).bytes.equals(expected))throw Error('Packaged Host icon differs from admitted source');verify();}});
}
module.exports={materializeMacAppIcon,admitMacAppIcon};
