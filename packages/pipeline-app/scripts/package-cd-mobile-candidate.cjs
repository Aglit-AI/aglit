'use strict';
// Read retained native identity only. No store request, command admission or evidence write.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const hashes=new Map();
const commit=/^[a-f0-9]{40}$/,digest=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const need=(value)=>{if(!value)throw Error('Exact retained mobile candidate unavailable');};
const closed=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...keys].sort().join(',');
const stamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.gid,s.nlink,s.mtimeNs,s.ctimeNs].map(String).join(':');
function git(directory,args,raw=false){const result=execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','diff.autoRefreshIndex=false','-c','maintenance.auto=false','-c','gc.auto=0',...args],{
  cwd:directory,encoding:raw?undefined:'utf8',timeout:5000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe'],
  env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'},
});return raw?result:result.trim();}
function packageIdentity(directory,sourceCommit,retained=false){
  if(retained){
    const bytes=git(directory,['show',sourceCommit+':packages/mobile-app/package.json'],true),value=JSON.parse(bytes);
    need(value.name==='@aglit-ai/mobile-app'&&typeof value.version==='string'&&/^\d+\.\d+\.\d+$/.test(value.version));
    return {version:value.version,stamp:sourceCommit+':'+crypto.createHash('sha256').update(bytes).digest('hex')};
  }
  const file=path.join(directory,'packages/mobile-app/package.json');files.canonical(file);
  const before=fs.lstatSync(file,{bigint:true});
  need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.size>0n&&before.size<=1048576n&&before.uid===BigInt(process.getuid())&&!(before.mode&0o022n));
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    need(stamp(fs.fstatSync(fd,{bigint:true}))===stamp(before));
    const bytes=fs.readFileSync(fd);
    need(BigInt(bytes.length)===before.size&&stamp(fs.fstatSync(fd,{bigint:true}))===stamp(before)&&stamp(fs.lstatSync(file,{bigint:true}))===stamp(before));
    // The parsed identity must be authored at the exact reported source.
    need(bytes.equals(git(directory,['show',sourceCommit+':packages/mobile-app/package.json'],true)));
    const value=JSON.parse(bytes);
    need(value.name==='@aglit-ai/mobile-app'&&typeof value.version==='string'&&value.version.length<=64&&/^\d+\.\d+\.\d+$/.test(value.version));
    return {version:value.version,stamp:stamp(before)};
  }finally{fs.closeSync(fd);}
}
function artifactStamp(file){
  files.canonical(file);const s=fs.lstatSync(file,{bigint:true});
  need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.size>0n&&s.size<=8n*1024n**3n&&s.uid===BigInt(process.getuid())&&!(s.mode&0o022n));
  return stamp(s);
}
async function artifactHash(file){
  const before=artifactStamp(file),previous=hashes.get(file);
  if(previous?.stamp===before)return previous;
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),hash=crypto.createHash('sha256');
  const buffer=Buffer.alloc(1024*1024),deadline=performance.now()+30000;let count,chunks=0;
  try{
    need(stamp(fs.fstatSync(fd,{bigint:true}))===before);
    while((count=fs.readSync(fd,buffer,0,buffer.length,null))>0){
      need(performance.now()<deadline);hash.update(buffer.subarray(0,count));
      if(++chunks%16===0)await new Promise(resolve=>setImmediate(resolve));
    }
    need(stamp(fs.fstatSync(fd,{bigint:true}))===before&&artifactStamp(file)===before);
    const value={stamp:before,sha256:hash.digest('hex')};hashes.set(file,value);
    while(hashes.size>8)hashes.delete(hashes.keys().next().value);
    return value;
  }finally{fs.closeSync(fd);}
}
function checkpointIdentity(platform,value,built,receipt){
  if(platform==='ios'){
    need(closed(value,['version','binding','state'])&&value.version===1&&value.state==='uploaded');
    const b=value.binding;
    need(closed(b,['source','sha256','bundleId','version','build'])&&b.source===built.source&&b.sha256===built.sha256&&b.bundleId==='ai.aglit.mobile'&&b.version===built.version&&typeof b.build==='string'&&b.build.length<=32&&/^[1-9][0-9]*$/.test(b.build));
    return b.build;
  }
  need(closed(value,['version','binding','state','editId','versionCode','productionVersionCode','reason','createdAt','updatedAt'])&&value.version===1&&value.state==='submitted'&&value.reason===null&&
    typeof value.editId==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(value.editId)&&Number.isSafeInteger(value.createdAt)&&value.createdAt>0&&Number.isSafeInteger(value.updatedAt)&&value.updatedAt>=value.createdAt&&value.updatedAt<=Date.now());
  const b=value.binding,code=value.versionCode;
  need(closed(b,['packageName','source','version','sha256','receiptSha256'])&&b.packageName==='ai.aglit.mobile'&&b.source===built.source&&b.version===built.version&&b.sha256===built.sha256&&b.receiptSha256===receipt.sha256);
  need(typeof code==='string'&&/^[1-9][0-9]{0,9}$/.test(code)&&Number(code)<=2100000000);
  need(value.productionVersionCode===null||typeof value.productionVersionCode==='string'&&/^[1-9][0-9]{0,9}$/.test(value.productionVersionCode)&&Number(value.productionVersionCode)<Number(code));
  return code;
}
/** Optional reader projection. Caller gates emission on an actually deployed API
 * reader. Missing, racing, unsupported or unresolved evidence returns no identity;
 * it never changes a held native occurrence or substitutes the latest store build. */
async function readMobileCandidate(target,sourceCommit,state){
  if(process.platform!=='darwin'||target?.package!=='packages/mobile-app'||target.platform&&target.platform!=='darwin'||!commit.test(sourceCommit||''))return undefined;
  if(!state||state.id!==target.id||state.package!==target.package||state.sha!==sourceCommit||
    !['ready','deploying','paused','waiting','attention','idle'].includes(state.phase)||state.stage==='build'||
    typeof state.startedAt!=='string'||!Number.isFinite(Date.parse(state.startedAt))||Date.parse(state.startedAt)>Date.now())return undefined;
  const platform=target.buildScript==='build:ios'?'ios':target.buildScript==='build:android'?'android':undefined;
  if(!platform)return undefined;
  try{
    const directory=target.directory;
    need(typeof directory==='string'&&path.isAbsolute(directory)&&path.normalize(directory)===directory);files.directory(directory);
    // An unaffected clean checkout may advance while its last built candidate
    // remains deployed. Only idle, exact observed descendants qualify here;
    // publisher admission continues requiring HEAD===the saved artifact source.
    const retained=state.phase==='idle'&&state.deployedSha===sourceCommit&&commit.test(state.observedSha||'')&&state.observedSha!==sourceCommit;
    const assertSource=()=>{
      need(git(directory,['rev-parse','--show-toplevel'])===directory&&git(directory,['rev-parse','HEAD'])===(retained?state.observedSha:sourceCommit)&&!git(directory,['status','--porcelain','--untracked-files=no']));
      if(retained)git(directory,['merge-base','--is-ancestor',sourceCommit,state.observedSha]);
    };
    assertSource();const pkg=packageIdentity(directory,sourceCommit,retained);
    const stateDirectory=path.join(directory,'.deploy-state');files.directory(stateDirectory);
    const receiptFile=path.join(stateDirectory,'mobile-app-'+platform+'-package.json'),receipt=files.read(receiptFile);need(receipt);
    need(fs.lstatSync(receiptFile).mtimeMs>=Date.parse(state.startedAt));
    const built=JSON.parse(receipt.bytes);
    need(closed(built,['artifact','directory','platform','sha256','source','version'])&&built.platform===platform&&built.source===sourceCommit&&digest.test(built.sha256||'')&&typeof built.directory==='string');
    require('../../../scripts/deploy/mobile-release-version.cjs').assertRecordedVersion(directory,sourceCommit,built.version,{platform});
    const outputRoot=path.join(os.homedir(),'.aglit-ai/pipelines/release-artifacts',platform),relative=path.relative(outputRoot,built.directory);
    need((relative==='current'||uuid.test(relative))&&built.directory===path.join(outputRoot,relative)&&built.artifact===path.join(built.directory,platform==='ios'?'AglitAI.ipa':'app-release.aab'));
    files.directory(outputRoot);files.directory(built.directory);
    const checkpointFile=path.join(built.directory,platform==='ios'?'.aglit-ios-package-upload.json':'.aglit-android-package-production.json'),checkpoint=files.read(checkpointFile);need(checkpoint);
    const build=checkpointIdentity(platform,JSON.parse(checkpoint.bytes),built,receipt);
    const artifact=await artifactHash(built.artifact);need(artifact.sha256===built.sha256);
    files.unchanged(receiptFile,receipt);files.unchanged(checkpointFile,checkpoint);
    files.directory(stateDirectory);files.directory(outputRoot);files.directory(built.directory);
    assertSource();const current=packageIdentity(directory,sourceCommit,retained);need(current.version===pkg.version&&current.stamp===pkg.stamp&&artifactStamp(built.artifact)===artifact.stamp);
    return {sourceCommit,version:built.version,build};
  }catch{return undefined;}
}
module.exports={readMobileCandidate};
