'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
// Local source builds have their own explicit manifest. They never impersonate
// a signed/public baseline. The native guest owner and session gates still run.
function holdDevelopmentCustomerWorker(entryPath){
 if(process.env.NODE_ENV!=='development'||process.env.AGLIT_LOCAL_GUEST!=='1'||process.platform!=='darwin'||
    !path.isAbsolute(entryPath)||path.basename(entryPath)!=='main.js'||path.basename(path.dirname(entryPath))!=='electron')
  throw Error('Original development guest entry required');
 const root=path.dirname(path.dirname(entryPath)),file=path.join(root,'customer-development-worker.json');
 if(!root.startsWith(path.join(os.homedir(),'Library/Application Support/Aglit Host Development/sources')+path.sep))
  throw Error('Private development guest source required');
 const directory=fs.lstatSync(root),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 let closed=false;
 const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
 try{
  const before=fs.fstatSync(fd);
  if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid()||(directory.mode&0o022)||fs.realpathSync(root)!==root||
     !before.isFile()||before.uid!==process.getuid()||before.nlink!==1||(before.mode&0o077)||before.size<1||before.size>4096)
   throw Error('Private development worker manifest required');
  const value=JSON.parse(fs.readFileSync(fd,'utf8'));
  if(Object.keys(value).sort().join(',')!=='files,kind,source,sourceSha256'||value.kind!=='aglit-development-customer-worker-v1'||
     !/^[a-f0-9]{40}$/.test(value.source)||!/^[a-f0-9]{64}$/.test(value.sourceSha256)||!Array.isArray(value.files)||value.files.length!==2)
   throw Error('Development worker provenance required');
  const expected=['electron/customer-mac-guest-worker.js','electron/customer-gemini-worker.js'];
  for(const [index,row]of value.files.entries())if(Object.keys(row).sort().join(',')!=='bytes,path,sha256'||row.path!==expected[index]||
    !Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>64*1024**2||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error('Development worker closure required');
  const assertCurrent=()=>{const current=fs.lstatSync(root);if(closed||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before)||
    current.dev!==directory.dev||current.ino!==directory.ino||current.isSymbolicLink()||fs.realpathSync(root)!==root)throw Error('Original development worker changed');};
  assertCurrent();return{root,source:value.source,sourceSha256:value.sourceSha256,files:value.files,assertCurrent,close(){if(!closed){closed=true;fs.closeSync(fd);}}};
 }catch(error){fs.closeSync(fd);throw error;}
}
module.exports={holdDevelopmentCustomerWorker};
