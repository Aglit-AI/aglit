'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {parseWindowsPublisher,parseWindowsInstallerManifest,admitWindowsSignature}=require('./customer-windows-signature.cjs');
/** Metadata for the actual native NSIS candidate only. No publish or ZIP admission. */
async function writeCustomerWindowsInstallerManifest({output,sourceCommit,version,publisher,appExecutable,buildFlavor,allowUnsignedWindows=false}){
 if(process.platform!=='win32'||process.arch!=='x64'||!path.isAbsolute(output)||! /^[a-f0-9]{40}$/.test(sourceCommit)||! /^\d+\.\d+\.\d+$/.test(version))throw new Error('Native frozen Windows candidate required');
 const managed=buildFlavor==='managed-existing-vm',hasPublisher=publisher!==undefined;
 if(typeof allowUnsignedWindows!=='boolean'||buildFlavor!==undefined&&!managed||managed&&!hasPublisher&&allowUnsignedWindows!==true||allowUnsignedWindows&&(!managed||hasPublisher))throw Error('Explicit existing-VM signing policy required');
 if(hasPublisher)parseWindowsPublisher(publisher);
 const root=path.resolve(__dirname,'../..');
 if(execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8',timeout:10000}).trim()!==sourceCommit||execFileSync('git',['-C',root,'status','--porcelain','--untracked-files=no'],{encoding:'utf8',timeout:10000}).trim())throw new Error('Clean frozen Windows source required');
 if(publisher){parseWindowsPublisher(publisher);if(!appExecutable)throw Error('Actual signed host executable required');admitWindowsSignature(appExecutable,publisher);}
 const fileName=(managed?'Aglit.Managed-':'Aglit.Customer-')+version+'-windows-x64.exe';const file=path.join(output,fileName);const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw new Error('Actual native NSIS artifact required');
 const magic=Buffer.alloc(2);const fd=fs.openSync(file,'r');try{if(fs.readSync(fd,magic,0,2,0)!==2||magic.toString('ascii')!=='MZ')throw new Error('Windows executable artifact required');}finally{fs.closeSync(fd);}
 admitWindowsSignature(file,publisher,!publisher);
 const hash=createHash('sha256');for await(const bytes of fs.createReadStream(file))hash.update(bytes);const after=fs.lstatSync(file);
 if(after.ino!==before.ino||after.dev!==before.dev||after.size!==before.size||after.mtimeMs!==before.mtimeMs)throw new Error('Windows artifact changed during hashing');
 const manifest=parseWindowsInstallerManifest({kind:managed?'aglit-managed-host-installer':'aglit-customer-installer',version,platform:'windows',arch:'x64',sourceCommit,fileName,sha256:hash.digest('hex'),size:before.size,signed:Boolean(publisher),notarized:false,...(publisher?{publisher}:{})},managed);
 const target=path.join(output,'customer-installer-windows.json');fs.writeFileSync(target,JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});return target;
}
module.exports={writeCustomerWindowsInstallerManifest};
