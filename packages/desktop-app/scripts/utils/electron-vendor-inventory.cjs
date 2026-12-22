'use strict';
// Data-only official Electron inventory verification. No customer/runtime identity.
const fs=process.versions.electron?require('original-fs'):require('node:fs');
const path=require('node:path'),crypto=require('node:crypto');
function verifyElectronVendor(app,reviewed) {
 const found=[];
 const directory=p=>{const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o022)||fs.realpathSync(p)!==p)throw Error('Owned official Electron directory required');};
 function walk(dir){directory(dir);for(const name of fs.readdirSync(dir).sort()){
  const file=path.join(dir,name),relative=path.relative(app,file),s=fs.lstatSync(file);
  if(s.isSymbolicLink())found.push({path:relative,target:fs.readlinkSync(file)});
  else if(s.isDirectory())walk(file);
  else {
   if(!s.isFile()||s.uid!==process.getuid()||s.nlink!==1||s.size>256*1024**2)throw Error('Bounded official Electron file required');
   const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
   try{const before=fs.fstatSync(fd),bytes=fs.readFileSync(fd),after=fs.fstatSync(fd),named=fs.lstatSync(file);
    if(['dev','ino','mode','uid','nlink','size','mtimeMs','ctimeMs'].some(k=>s[k]!==before[k]||before[k]!==after[k]||after[k]!==named[k]))throw Error('Official Electron input changed');
    found.push({path:relative,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});
   }finally{fs.closeSync(fd);}
  }
 }}
 walk(app);
 if(!reviewed||reviewed.version!=='43.8.1'||JSON.stringify(found)!==JSON.stringify(reviewed.files))throw Error('Reviewed official Electron 43.8.1 distribution required');
 return {version:reviewed.version,files:found.length};
}
module.exports={verifyElectronVendor};
