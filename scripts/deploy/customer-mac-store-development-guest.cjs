'use strict';
// Local build-only resources. Never a publication/catalog entry or production
// fallback; the actual Apple Development app re-admits its matching profile.
const path=require('node:path'),cp=require('node:child_process');
const native=require('./customer-mac-native-guest.cjs');
const schema=require('../../packages/host-setup-shared/src/contracts/customer-development-guest-baseline.schema.json');
const descriptorName='customer-development-guest-baseline.json',archiveName='customer-development-guest-runtime.zip';
const fail=()=>{throw Error('Exact local Mac Store development guest resources required');};
function admit(directory,mode){
  if(mode!=='development'||typeof directory!=='string'||!path.isAbsolute(directory)||path.resolve(directory)!==directory)fail();
  native.directory(directory);const descriptor=native.held(path.join(directory,descriptorName),16384);let archive;
  try{
    const value=require('./package-customer-mac.cjs').validate(schema,JSON.parse(descriptor.bytes));
    const file=path.join(directory,archiveName);archive=native.hashed(file,2147483648);
    if(archive.bytes!==value.bytes||archive.sha256!==value.sha256)fail();
    const marker='Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json';
    const source='import sys,json,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z:\n i=z.getinfo(sys.argv[2]);assert 0<i.file_size<=16777216;print(z.read(i).decode("utf-8"))';
    const info=JSON.parse(cp.execFileSync('/usr/bin/python3',['-I','-S','-c',source,file,marker],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:16777216,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}}));
    const identity=require('../../packages/desktop-app/scripts/utils/build-info-fingerprint').computeBuildIdentity(info);
    if(info.gitCommit!==value.sourceCommit||info.version!==value.version||info.dirty!==false||Object.hasOwn(info,'runtimeReleaseFeedUrl')||info.fingerprint!==value.baselineFingerprint||identity.fingerprint!==info.fingerprint||identity.buildId!==info.buildId)fail();
    const verify=()=>{descriptor.assertCurrent();archive.assertCurrent();};verify();
    return{descriptor:value,resources:[{from:path.join(directory,descriptorName),to:descriptorName},{from:file,to:archiveName}],verify,
      verifyCopied(resources){
        if(!require('./customer-controller-package.cjs').read(path.join(resources,descriptorName),16384).equals(descriptor.bytes))fail();
        const copy=native.hashed(path.join(resources,archiveName),2147483648);try{if(copy.bytes!==value.bytes||copy.sha256!==value.sha256)fail();copy.assertCurrent();verify();}finally{copy.close();}
      },close(){archive.close();descriptor.close();}};
  }catch(error){archive?.close();descriptor.close();throw error;}
}
module.exports={admit,descriptorName,archiveName};
