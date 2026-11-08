'use strict';
const fs=require('node:fs'),path=require('node:path');
const {readComputerUseDevelopment}=require('./computer-use-development.cjs');
const startupStamp=stat=>['dev','ino','uid','gid','mode','nlink','size','mtimeNs','ctimeNs'].map(key=>String(stat[key])).join(':');
let privateStartup;
function closePrivateStartup(){if(privateStartup){for(const held of privateStartup.held)fs.closeSync(held.fd);privateStartup=undefined;}}
function currentPrivateStartup(){
 if(!privateStartup)return false;
 try{return fs.realpathSync(privateStartup.parent.file)===privateStartup.parent.file&&startupStamp(fs.lstatSync(privateStartup.parent.file,{bigint:true}))===privateStartup.parent.stamp&&privateStartup.held.every(held=>fs.realpathSync(held.file)===held.file&&startupStamp(fs.lstatSync(held.file,{bigint:true}))===held.stamp&&startupStamp(fs.fstatSync(held.fd,{bigint:true}))===held.stamp);}
 catch{return false;}
}
function isDevelopmentNodeUsabilityCurrent(file){return currentPrivateStartup()&&privateStartup.startup.nodeExecutable===file&&privateStartup.usable===true;}
function rememberDevelopmentNodeUsability(file){
 if(process.platform!=='win32')return;
 if(!currentPrivateStartup()||privateStartup.startup.nodeExecutable!==file)throw Error('Original development Node changed during admission');
 privateStartup.usable=true;
}
process.once('exit',closePrivateStartup);

// Source Dev already has a private CLI startup receipt for its original Node.
// It has no installed resources/app runtime, and must never borrow another profile.
function readDevelopmentNodeExecutable() {
 const receipt=readComputerUseDevelopment();
 if(!receipt)return null;
 const need=value=>{if(!value)throw Error('Original private development Node startup required');};
 const file=path.join(receipt.root,'cli-startup.json');
 if(!fs.existsSync(file))return null; // Older source profiles may retain a packaged dev runtime.
 const parentBefore=fs.lstatSync(receipt.root,{bigint:true});
 const before=fs.lstatSync(file,{bigint:true});
 need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.size>0n&&before.size<=16384n&&fs.realpathSync(file)===file);
 let bytes,startup;
 if(privateStartup){
  if(privateStartup.file===file&&currentPrivateStartup())startup=privateStartup.startup;
  else closePrivateStartup();
 }
 if(!startup&&process.platform==='win32')bytes=require('../../../scripts/deploy/pipeline-windows-private.cjs').heldPrivateBytes(file,16384);
 else if(!startup) {
  need(before.uid===BigInt(process.getuid())&&!(before.mode&0o077n));
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {const held=fs.fstatSync(fd,{bigint:true});need(held.ino===before.ino&&held.dev===before.dev);bytes=fs.readFileSync(fd);}finally{fs.closeSync(fd);}
 }
 const after=fs.lstatSync(file,{bigint:true});
 need(['dev','ino','size','mtimeNs','ctimeNs'].every(key=>before[key]===after[key]));
 if(!startup)startup=JSON.parse(bytes);
 need(startup&&Object.keys(startup).sort().join(',')==='kind,launcher,nodeExecutable'&&startup.kind==='aglit-computer-use-cli-startup-v1'&&startup.launcher===path.join(receipt.root,'cli-launcher.cjs'));
 const launcher=fs.lstatSync(startup.launcher);
 need(launcher.isFile()&&!launcher.isSymbolicLink()&&fs.realpathSync(startup.launcher)===startup.launcher);
 need(typeof startup.nodeExecutable==='string'&&path.isAbsolute(startup.nodeExecutable)&&fs.realpathSync(startup.nodeExecutable)===startup.nodeExecutable);
 const binary=fs.lstatSync(startup.nodeExecutable);
 need(binary.isFile()&&!binary.isSymbolicLink()&&path.basename(startup.nodeExecutable)===(process.platform==='win32'?'node.exe':'node'));
 need(process.platform==='win32'||((binary.uid===0||binary.uid===process.getuid())&&!(binary.mode&0o022)));
 // Keep the exact admitted original file open. Any replacement, content or
 // security-metadata change invalidates the proof before it can be reused.
 if(process.platform==='win32'&&!privateStartup){
  const held=[];
  try{
   for(const target of [file,startup.launcher,startup.nodeExecutable]){
    const named=fs.lstatSync(target,{bigint:true}),stamp=startupStamp(named);
    need(named.isFile()&&!named.isSymbolicLink()&&fs.realpathSync(target)===target&&(target!==file||stamp===startupStamp(after)));
    const fd=fs.openSync(target,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));held.push({file:target,fd,stamp});
    need(startupStamp(fs.fstatSync(fd,{bigint:true}))===stamp&&startupStamp(fs.lstatSync(target,{bigint:true}))===stamp);
   }
   need(startupStamp(fs.lstatSync(receipt.root,{bigint:true}))===startupStamp(parentBefore));
   privateStartup={file,held,startup,usable:false,parent:{file:receipt.root,stamp:startupStamp(parentBefore)}};
  }catch(error){for(const item of held)fs.closeSync(item.fd);throw error;}
 }
 return startup.nodeExecutable;
}
module.exports={readDevelopmentNodeExecutable,isDevelopmentNodeUsabilityCurrent,rememberDevelopmentNodeUsability};
