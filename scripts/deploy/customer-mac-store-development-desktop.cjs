'use strict';
// Optional native-development resource only. Publication builds reject it.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const contract = require('../../packages/host-setup-shared/src/contracts/customer-desktop-development-runtime.cjs');
const {descriptorName, archiveName, parseCustomerDesktopDevelopmentRuntime:parse} = contract;
const stamp = s => [s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
function directory(file) {
  const stat=fs.lstatSync(file);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid!==process.getuid() ||
      (stat.mode&0o022) || fs.realpathSync(file)!==file) throw Error('Owned development resource directory required');
}
function held(file,maximum,hash=false) {
  const before=fs.lstatSync(file,{bigint:true});
  if (!before.isFile() || before.isSymbolicLink() || before.uid!==BigInt(process.getuid()) ||
      before.nlink!==1n || (before.mode&0o022n) || before.size<1n || before.size>BigInt(maximum) ||
      fs.realpathSync(file)!==file) throw Error('Original signed development resource required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const verify=()=>{if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(before))throw Error('Development resource changed');};
    verify();let bytes,digest;
    if(hash){const h=crypto.createHash('sha256'),b=Buffer.alloc(65536);let total=0;for(;;){const n=fs.readSync(fd,b,0,b.length,null);if(!n)break;total+=n;h.update(b.subarray(0,n));}if(total!==Number(before.size))throw Error('Development resource changed');digest=h.digest('hex');}
    else bytes=fs.readFileSync(fd);
    verify();return{fd,bytes,sha256:digest,size:Number(before.size),verify,close:()=>fs.closeSync(fd)};
  }catch(error){fs.closeSync(fd);throw error;}
}
function admit(directoryPath,mode) {
  if(mode!=='development'||!path.isAbsolute(directoryPath)||path.resolve(directoryPath)!==directoryPath)throw Error('Apple Development runtime resources required');
  directory(directoryPath);const descriptor=held(path.join(directoryPath,descriptorName),16384);let archive;
  try {
    const value=parse(JSON.parse(descriptor.bytes));
    if(value.entrySha256!==crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,'../../packages/desktop-app/scripts/customer-development-entry.cjs'))).digest('hex'))throw Error('Canonical sealed development entry required');
    archive=held(path.join(directoryPath,archiveName),512*1024**2,true);
    if(archive.size!==value.bytes||archive.sha256!==value.sha256)throw Error('Signed development runtime archive changed');
    const verify=()=>{descriptor.verify();archive.verify();};
    return {descriptor:value,resources:[{from:path.join(directoryPath,descriptorName),to:descriptorName},{from:path.join(directoryPath,archiveName),to:archiveName}],verify,
      verifyCopied(resources){const d=held(path.join(resources,descriptorName),16384);let a;try{a=held(path.join(resources,archiveName),512*1024**2,true);if(!d.bytes.equals(descriptor.bytes)||a.size!==value.bytes||a.sha256!==value.sha256)throw Error('Copied development runtime changed');d.verify();a.verify();verify();}finally{d.close();a?.close();}},
      close(){archive.close();descriptor.close();}};
  }catch(error){archive?.close();descriptor.close();throw error;}
}
// Run once on the original developer Mac through its normal signing session.
// No VM-specific source bytes or credentials enter this reusable native shell.
function create({root,outputDirectory,fleet}) {
  if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('Original Mac development signing workflow required');
  directory(outputDirectory);
  for(const name of [descriptorName,archiveName])if(fs.existsSync(path.join(outputDirectory,name)))throw Error('Preserve the existing development runtime resource');
  const shell=require('../../packages/desktop-app/scripts/customer-development-electron.cjs');
  const temporary=fs.mkdtempSync(path.join(outputDirectory,'.development-runtime-'));fs.chmodSync(temporary,0o700);
  const workspace='/Users/admin/Library/Application Support/Aglit Host Development/sources/aglit-00000000-0000-4000-8000-000000000000/workspace';
  const compiledRuntime='packages/desktop-app/dist-dev-electron/host-builds/'+'0'.repeat(64),app=path.join(temporary,'Aglit AI (Dev).app');
  try {
    shell.prepareUnsignedContainer({destination:app,workspace,compiledRuntime,fleet,sourceRoot:root});
    const keychain=require('./macos-signing-keychain.cjs').prepareManagedMacSigningKeychain();
    execFileSync('/usr/bin/codesign',['--force','--deep','--timestamp=none','--sign','Developer ID Application: Aglit AI, Inc. (8DVJD3J343)',...(keychain?['--keychain',keychain]:[]),app],{stdio:['ignore','ignore','pipe'],timeout:120000});
    shell.verifySignedContainer({app,workspace,compiledRuntime});
    const archive=path.join(outputDirectory,archiveName);
    execFileSync('/usr/bin/ditto',['-c','-k','--keepParent','--norsrc','--noextattr',app,archive],{stdio:'ignore',timeout:120000});fs.chmodSync(archive,0o600);
    const expandedBytes=Number(execFileSync('/usr/bin/python3',['-I','-S','-c','import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z: print(sum(i.file_size for i in z.infolist()))',archive],{encoding:'utf8',timeout:30000}));
    const a=held(archive,512*1024**2,true);try{
      const value=parse({kind:'aglit-customer-development-runtime-v1',electronVersion:'43.8.1',bundleId:'ai.aglit-dev.desktop',publisherTeamId:'8DVJD3J343',bytes:a.size,expandedBytes,sha256:a.sha256,entrySha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(app,'Contents/Resources/app/dev-entry.cjs'))).digest('hex')});
      a.verify();fs.writeFileSync(path.join(outputDirectory,descriptorName),JSON.stringify(value),{flag:'wx',mode:0o600});return value;
    }finally{a.close();}
  }finally{fs.rmSync(temporary,{recursive:true,force:true});}
}
module.exports={admit,create,descriptorName,archiveName};
