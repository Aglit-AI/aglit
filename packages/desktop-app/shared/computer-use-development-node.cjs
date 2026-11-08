'use strict';
const fs=require('node:fs'),path=require('node:path');
const {readComputerUseDevelopment}=require('./computer-use-development.cjs');

// Source Dev already has a private CLI startup receipt for its original Node.
// It has no installed resources/app runtime, and must never borrow another profile.
function readDevelopmentNodeExecutable() {
 const receipt=readComputerUseDevelopment();
 if(!receipt)return null;
 const need=value=>{if(!value)throw Error('Original private development Node startup required');};
 const file=path.join(receipt.root,'cli-startup.json');
 if(!fs.existsSync(file))return null; // Older source profiles may retain a packaged dev runtime.
 const before=fs.lstatSync(file,{bigint:true});
 need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.size>0n&&before.size<=16384n&&fs.realpathSync(file)===file);
 let bytes;
 if(process.platform==='win32')bytes=require('../../../scripts/deploy/pipeline-windows-private.cjs').heldPrivateBytes(file,16384);
 else {
  need(before.uid===BigInt(process.getuid())&&!(before.mode&0o077n));
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {const held=fs.fstatSync(fd,{bigint:true});need(held.ino===before.ino&&held.dev===before.dev);bytes=fs.readFileSync(fd);}finally{fs.closeSync(fd);}
 }
 const after=fs.lstatSync(file,{bigint:true});
 need(['dev','ino','size','mtimeNs','ctimeNs'].every(key=>before[key]===after[key]));
 const startup=JSON.parse(bytes);
 need(startup&&Object.keys(startup).sort().join(',')==='kind,launcher,nodeExecutable'&&startup.kind==='aglit-computer-use-cli-startup-v1'&&startup.launcher===path.join(receipt.root,'cli-launcher.cjs'));
 const launcher=fs.lstatSync(startup.launcher);
 need(launcher.isFile()&&!launcher.isSymbolicLink()&&fs.realpathSync(startup.launcher)===startup.launcher);
 need(typeof startup.nodeExecutable==='string'&&path.isAbsolute(startup.nodeExecutable)&&fs.realpathSync(startup.nodeExecutable)===startup.nodeExecutable);
 const binary=fs.lstatSync(startup.nodeExecutable);
 need(binary.isFile()&&!binary.isSymbolicLink()&&path.basename(startup.nodeExecutable)===(process.platform==='win32'?'node.exe':'node'));
 need(process.platform==='win32'||((binary.uid===0||binary.uid===process.getuid())&&!(binary.mode&0o022)));
 return startup.nodeExecutable;
}
module.exports={readDevelopmentNodeExecutable};
