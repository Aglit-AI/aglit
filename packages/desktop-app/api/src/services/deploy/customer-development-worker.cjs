'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
function originalSharedRoot(entryPath){
 const descriptor=Object.getOwnPropertyDescriptor(process,Symbol.for('aglit.signed-customer-development-v1')),admission=descriptor?.value;
 if(!descriptor||descriptor.writable||descriptor.configurable||!Object.isFrozen(admission)||admission.kind!=='aglit-signed-customer-development-v1'||admission.guestUid!==process.getuid()||typeof admission.assertCurrent!=='function')throw Error('Signed original source entry required');
 admission.assertCurrent();
 const virtualRoot=path.dirname(path.dirname(entryPath)),generationRoot=path.dirname(virtualRoot),generation=path.basename(generationRoot);
 if(!/^[a-f0-9]{64}$/.test(generation)||generationRoot!==path.join(admission.workspace,'packages/desktop-app/dist-dev-electron/host-builds',generation))throw Error('Original generation workspace required');
 const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
 const receipt=(file,max)=>{const before=fs.lstatSync(file),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{
  if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid()||before.nlink!==1||(before.mode&0o077)||before.size<1||before.size>max||fs.realpathSync(file)!==file||stamp(before)!==stamp(fs.fstatSync(fd)))throw Error('Private source receipt required');
  const bytes=fs.readFileSync(fd);if(stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(fs.lstatSync(file)))throw Error('Source receipt changed');return bytes;
 }finally{fs.closeSync(fd)}};
 const admissionFile=path.join(generationRoot,'admission.json'),manifestFile=path.join(generationRoot,'generation.json'),sessionFile=path.join(admission.sessionDirectory,'session.json');
 const admittedBytes=receipt(admissionFile,8192),manifestBytes=receipt(manifestFile,2*1024**2),sessionBytes=receipt(sessionFile,8192);
 const selected=JSON.parse(admittedBytes),manifest=JSON.parse(manifestBytes),session=JSON.parse(sessionBytes),fields=['sourceSessionId','installationId','hostBinding','vmId','enrollmentRevision','guestUid'];
 if(selected.kind!=='aglit-desktop-source-admission-v1'||selected.generationSha256!==generation||selected.sourceSessionId!==admission.sourceSessionId||selected.vmId!==admission.vmId||fields.some(k=>selected[k]!==session[k])||
  crypto.createHash('sha256').update(manifestBytes).digest('hex')!==generation||manifest.kind!=='aglit-desktop-source-generation-manifest-v1'||manifest.sourceCommit!==selected.sourceCommit||manifest.sourceSha256!==selected.sourceSha256)throw Error('Original source manifest required');
 const root=path.join('/Volumes/My Shared Files/aglit-bootstrap/desktop-development',admission.sourceSessionId,'generations',generation,'desktop-app'),link=fs.lstatSync(virtualRoot);
 const assertCurrent=()=>{admission.assertCurrent();const current=fs.lstatSync(virtualRoot);
  if(!current.isSymbolicLink()||current.uid!==process.getuid()||stamp(current)!==stamp(link)||fs.readlinkSync(virtualRoot)!==root||fs.realpathSync(virtualRoot)!==root||
   !receipt(admissionFile,8192).equals(admittedBytes)||!receipt(manifestFile,2*1024**2).equals(manifestBytes)||!receipt(sessionFile,8192).equals(sessionBytes))throw Error('Original shared source changed');};
 assertCurrent();return{root,assertCurrent,manifest};
}
// Local source builds have their own explicit manifest. They never impersonate
// a signed/public baseline. The native guest owner and session gates still run.
function holdDevelopmentCustomerWorker(entryPath){
 if(process.platform==='win32')return require('../../../../electron/customer-windows-development-source').holdWindowsDevelopmentCustomerWorker(entryPath);
 if(process.env.NODE_ENV!=='development'||process.env.AGLIT_LOCAL_GUEST!=='1'||process.platform!=='darwin'||
    !path.isAbsolute(entryPath)||path.basename(entryPath)!=='main.js'||path.basename(path.dirname(entryPath))!=='electron')
  throw Error('Original development guest entry required');
 const virtualRoot=path.dirname(path.dirname(entryPath));
 if(!virtualRoot.startsWith(path.join(os.homedir(),'Library/Application Support/Aglit Host Development/sources')+path.sep))
  throw Error('Private development guest source required');
 const shared=fs.lstatSync(virtualRoot).isSymbolicLink()?originalSharedRoot(entryPath):undefined;
 const root=shared?.root??virtualRoot,file=path.join(root,'customer-development-worker.json');
 const directory=fs.lstatSync(root),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 let closed=false;
 const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
 try{
  const before=fs.fstatSync(fd);
  if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid()||(directory.mode&0o022)||fs.realpathSync(root)!==root||
     !before.isFile()||before.uid!==process.getuid()||before.nlink!==1||(before.mode&0o077)||before.size<1||before.size>4096)
   throw Error('Private development worker manifest required');
  const workerBytes=fs.readFileSync(fd),value=JSON.parse(workerBytes.toString('utf8'));
  if(shared){const rows=shared.manifest.files.filter(row=>row.path==='desktop-app/customer-development-worker.json');
   if(rows.length!==1||rows[0].bytes!==before.size||rows[0].sha256!==crypto.createHash('sha256').update(workerBytes).digest('hex')||value.source!==shared.manifest.sourceCommit||value.sourceSha256!==shared.manifest.sourceSha256)throw Error('Shared worker provenance changed');}
  if(Object.keys(value).sort().join(',')!=='files,kind,source,sourceSha256'||value.kind!=='aglit-development-customer-worker-v1'||
     !/^[a-f0-9]{40}$/.test(value.source)||!/^[a-f0-9]{64}$/.test(value.sourceSha256)||!Array.isArray(value.files)||value.files.length!==1)
   throw Error('Development worker provenance required');
  const expected=['electron/customer-mac-guest-worker.js'];
  for(const [index,row]of value.files.entries())if(Object.keys(row).sort().join(',')!=='bytes,path,sha256'||row.path!==expected[index]||
    !Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>64*1024**2||!/^[a-f0-9]{64}$/.test(row.sha256))throw Error('Development worker closure required');
  const assertCurrent=()=>{shared?.assertCurrent();const current=fs.lstatSync(root);if(closed||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before)||
    current.dev!==directory.dev||current.ino!==directory.ino||current.isSymbolicLink()||fs.realpathSync(root)!==root)throw Error('Original development worker changed');};
  assertCurrent();return{root,source:value.source,sourceSha256:value.sourceSha256,files:value.files,assertCurrent,close(){if(!closed){
   const current=fs.fstatSync(fd);
   if(current.dev!==before.dev||current.ino!==before.ino)throw Error('Development worker descriptor changed before closure');
   fs.closeSync(fd);closed=true;
  }}};
 }catch(error){fs.closeSync(fd);throw error;}
}
module.exports={holdDevelopmentCustomerWorker};
