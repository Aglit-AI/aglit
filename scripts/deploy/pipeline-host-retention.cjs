'use strict';
// Only successful host jobs with an exact immutable sealed receipt may retire
// their recorded generated intermediates. Unknown/failed/active output is kept.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {pipelineRoot}=require('./pipeline-build-lane.cjs');
const {parseHostControllerUpdate}=require('./pipeline-host-controller-update.cjs');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
function fileDigest(file){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),before=fs.fstatSync(fd),hash=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024);try{let size=0;for(;;){const n=fs.readSync(fd,buffer,0,buffer.length,null);if(!n)break;size+=n;if(size>32*1024**3)throw Error('Sealed host size exceeded');hash.update(buffer.subarray(0,n));}const after=fs.fstatSync(fd),named=fs.lstatSync(file);for(const st of [after,named])if(['dev','ino','size','mtimeMs','ctimeMs','nlink','mode'].some(k=>before[k]!==st[k]))throw Error('Sealed payload changed');return hash.digest('hex');}finally{fs.closeSync(fd);}}
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function metadata(file,maximum=65536){
 const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>maximum||(process.getuid&&(s.uid!==process.getuid()||(s.mode&0o077)))||fs.realpathSync(file)!==file)throw Error('Protected host lifecycle metadata required');return fs.readFileSync(file);
}
function sourceOwner(config,source,revision){
 const abi=`${process.platform}-${process.arch}-node${process.versions.node.split('.')[0]}`;
 const ownedLanes=[abi,abi+'-dependencies-v2',abi+'-host-source-v3',abi+'-host-source-v4'].map(name=>path.join(pipelineRoot(config),'host-app',name));
 if(!ownedLanes.some(lane=>require('./pipeline-lane-layout.cjs').laneSourceMatches(lane,source,revision))||fs.realpathSync(source)!==source)throw Error('Exact host build lane source required');
 const value=JSON.parse(metadata(path.join(path.dirname(source),'source-owner.json')));
 if(!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,value))throw Error('Original host source owner changed');
}
function recordOutputs(config,job,source){
 sourceOwner(config,source,job.sha);const paths=[];
 for(const target of [path.join(source,'packages/host-app/.build/customer-controller-'+job.id),path.join(source,'release/customer-'+job.id)]){
  if(!fs.existsSync(target))continue;const s=fs.lstatSync(target);
  if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(target)!==target||(process.getuid&&s.uid!==process.getuid()))throw Error('Exact generated host output required');
  paths.push({path:target,dev:s.dev,ino:s.ino});
 }
 return {version:1,sourceRoot:source,paths};
}
function retireIntermediates(config,manifest){
 const rows=[];if((manifest.children??[]).some(pid=>{try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}}))return [{jobId:manifest.jobId,action:'preserved',reason:'host-child-still-live'}];if(manifest.buildMode!=='host-controller'||manifest.state!=='admitted'||manifest.finished!==true||!manifest.hostOwnedOutputs)return rows;
 try{
  if(!ID.test(manifest.jobId)||!/^[a-f0-9]{40}$/.test(manifest.source)||!/^[a-f0-9]{64}$/.test(manifest.receiptDigest))throw Error('Exact completed host build required');
  const owned=manifest.hostOwnedOutputs;if(!owned||Object.keys(owned).sort().join(',')!=='paths,sourceRoot,version'||owned.version!==1||!Array.isArray(owned.paths)||owned.paths.length>2)throw Error('Closed host output ownership required');
  sourceOwner(config,owned.sourceRoot,manifest.source);
  const sealedPath=path.join(config.stateDirectory,'host-controller-releases',manifest.jobId+'.json'),sealedBytes=metadata(sealedPath);
  const sealed=parseHostControllerUpdate(JSON.parse(sealedBytes));
  if(sha(sealedBytes)!==manifest.receiptDigest||sealed.releaseId!==manifest.jobId||sealed.sourceCommit!==manifest.source)throw Error('Exact sealed host release required');
  for(const [platform,installer]of Object.entries(sealed.installers)){
   const root=path.join(config.stateDirectory,'host-controller-releases',manifest.jobId,platform);
   if(path.dirname(installer.manifestPath)!==root||path.dirname(installer.installerPath)!==root)throw Error('Sealed installer outside exact release');
   const bytes=metadata(installer.manifestPath,16384),value=JSON.parse(bytes),s=fs.lstatSync(installer.installerPath);
   if(sha(bytes)!==installer.manifestSha256||!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size!==value.size||fileDigest(installer.installerPath)!==value.sha256||value.sourceCommit!==(installer.artifactSourceCommit??sealed.sourceCommit))throw Error('Sealed installer custody changed');
  }
  const expected=new Set([path.join(owned.sourceRoot,'packages/host-app/.build/customer-controller-'+manifest.jobId),path.join(owned.sourceRoot,'release/customer-'+manifest.jobId)]);
  for(const item of owned.paths){
   if(!item||Object.keys(item).sort().join(',')!=='dev,ino,path'||!expected.delete(item.path)||!Number.isSafeInteger(item.dev)||!Number.isSafeInteger(item.ino))throw Error('Exact generated output identity required');
   if(!fs.existsSync(item.path))continue;const s=fs.lstatSync(item.path);
   if(!s.isDirectory()||s.isSymbolicLink()||s.dev!==item.dev||s.ino!==item.ino||fs.realpathSync(item.path)!==item.path)throw Error('Generated output was replaced; preserve');
   // Never descend into links, mounted devices, source registrations or special files.
   let count=0;const visit=directory=>{for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
    if(++count>40000||entry.name==='.git')throw Error('Unknown generated host tree');const full=path.join(directory,entry.name),stat=fs.lstatSync(full);
    if(stat.dev!==s.dev||process.getuid&&stat.uid!==process.getuid())throw Error('Generated host tree owner/device changed');
    if(stat.isSymbolicLink())continue;if(stat.isDirectory())visit(full);else if(!stat.isFile())throw Error('Special generated host file; preserve');
   }};visit(item.path);
   fs.rmSync(item.path,{recursive:true});rows.push({jobId:manifest.jobId,path:item.path,action:'removed-host-intermediate',sealedReceiptDigest:manifest.receiptDigest});
  }
 }catch(error){rows.push({jobId:manifest.jobId,action:'preserved',reason:'host-output-ownership-unverified'});}
 return rows;
}
function assertSealedCapacity(directory,additionalBytes){
 if(!fs.existsSync(directory))return;
 const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(directory)!==directory)throw Error('Canonical sealed host store required');
 const names=fs.readdirSync(directory);if(names.length>256)throw Error('Sealed host store inventory bound reached; supported retirement required');
 for(const name of names){const item=fs.lstatSync(path.join(directory,name));if(item.isDirectory()&&(!ID.test(name)||!names.includes(name+'.json')))throw Error('Unsettled sealed host output retained; inspect original build');if(!item.isDirectory()&&!name.endsWith('.json'))throw Error('Unknown sealed host content retained');}
 let count=0,total=0;
 for(const name of names){if(!name.endsWith('.json'))continue;const binding=parseHostControllerUpdate(JSON.parse(metadata(path.join(directory,name))));
  if(name!==binding.releaseId+'.json')throw Error('Unknown sealed host receipt; preserve');count++;
  for(const [platform,item]of Object.entries(binding.installers)){
   const expected=path.join(directory,binding.releaseId,platform);if(path.dirname(item.manifestPath)!==expected||path.dirname(item.installerPath)!==expected)throw Error('Unknown sealed host payload; preserve');
   const raw=metadata(item.manifestPath,16384),value=JSON.parse(raw);if(sha(raw)!==item.manifestSha256||!Number.isSafeInteger(value.size)||value.size<1)throw Error('Unknown sealed host size; preserve');total+=value.size;
  }
 }
 // A hard admission bound stops disk growth. Current installed/pending/unknown
 // releases are never deleted to make room; retirement needs authoritative pins.
 if(count>=8||total+additionalBytes>128*1024**3)throw Error('Sealed host retention budget reached; retire only an authoritatively inactive release');
}
module.exports={recordOutputs,retireIntermediates,assertSealedCapacity};
