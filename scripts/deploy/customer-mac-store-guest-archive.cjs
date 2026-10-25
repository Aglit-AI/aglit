'use strict';
const fs=require('node:fs'),path=require('node:path');
const {admitCustomerMacVendorBootstrap,resource}=require('./customer-mac-vendor-bootstrap.cjs');
const {createMacStoreGuestArchive,verifyMacStoreGuestArchive}=require('../../packages/host-setup-shared/src/contracts/customer-mac-store-guest-archive.cjs');
const archiveName='customer-vendor-bootstrap.zip',descriptorName='customer-vendor-bootstrap-archive.json';
const fail=()=>{throw Error('Source-admitted signed guest bootstrap archive required')};
/** Build-time only. Native source admission includes the signed original
 * bundle, compiler receipt, source hashes and unchanged held input files. */
function prepare(options) {
 if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).sort().join(',')!=='manifestPath,output')fail();
 const {manifestPath,output}=options;
 if(typeof output!=='string'||!path.isAbsolute(output)||path.resolve(output)!==output||/[\x00-\x1f\x7f]/.test(output)||fs.existsSync(output))fail();
 const parent=path.dirname(output),s=fs.lstatSync(parent);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o022)||fs.realpathSync(parent)!==parent)fail();
 const admitted=admitCustomerMacVendorBootstrap(manifestPath);
 try {
  admitted.assertSource();
  const original=admitted.resources.find(x=>x.to===resource);if(!original)fail();
  const bytes=fs.readFileSync(original.from),archive=createMacStoreGuestArchive(bytes,{bytes:admitted.manifest.bytes,sha256:admitted.manifest.sha256});
  const proof=verifyMacStoreGuestArchive(archive,{bytes:admitted.manifest.bytes,sha256:admitted.manifest.sha256});
  admitted.assertSource();
  const descriptor={kind:'aglit-mac-store-guest-bootstrap-archive-v1',...proof,nativeManifest:admitted.manifest};
  fs.mkdirSync(output,{mode:0o700});
  const originals=[[archiveName,archive],[descriptorName,Buffer.from(JSON.stringify(descriptor)+'\n')]];
  for(const [leaf,data] of originals) {
   const fd=fs.openSync(path.join(output,leaf),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
   try{fs.writeFileSync(fd,data);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  }
  const verifyCopied=root=>{
   for(const [leaf,expected] of originals){
    const file=path.join(root,leaf),before=fs.lstatSync(file),stamp=v=>[v.dev,v.ino,v.mode,v.uid,v.nlink,v.size,v.mtimeMs,v.ctimeMs].join(':');
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||![0,process.getuid()].includes(before.uid)||(before.mode&0o022)||before.size!==expected.length||fs.realpathSync(file)!==file)fail();
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{if(stamp(fs.fstatSync(fd))!==stamp(before))fail();const bytes=fs.readFileSync(fd);if(!bytes.equals(expected)||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))fail()}finally{fs.closeSync(fd)}
   }
   admitted.assertSource();
  };
  verifyCopied(output);
  return Object.freeze({descriptor,resources:[{from:path.join(output,archiveName),to:archiveName},{from:path.join(output,descriptorName),to:descriptorName}],
   assertSource:()=>verifyCopied(output),verifyCopied,close:()=>admitted.close()});
 } catch(error){admitted.close();throw error}
}
module.exports={prepare,archiveName,descriptorName};
