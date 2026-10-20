'use strict';
// Generated intermediates require sealed success or an early ownership plan,
// native closure and fresh canonical failed-job retention authority.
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
 if(process.platform==='win32'&&process.arch==='x64'&&process.versions.node.split('.')[0]==='24')ownedLanes.push(path.join(pipelineRoot(config),'h'));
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
function planOutputs(config,job,source){
 if(!ID.test(job.id)||!/^[a-f0-9]{40}$/.test(job.sha))throw Error('Exact host build output owner required');
 sourceOwner(config,source,job.sha);
 const paths=[path.join(source,'packages/host-app/.build/customer-controller-'+job.id),path.join(source,'release/customer-'+job.id)];
 for(const target of paths){for(let parent=path.dirname(target);parent!==source;parent=path.dirname(parent)){if(fs.existsSync(parent)&&(fs.lstatSync(parent).isSymbolicLink()||fs.realpathSync(parent)!==parent))throw Error('Canonical host output parents required');}try{fs.lstatSync(target);throw Error('Original host output already exists; preserve without adoption');}catch(error){if(error.code!=='ENOENT')throw error;}}
 return {version:1,jobId:job.id,source:job.sha,sourceRoot:source,createdAt:Date.now(),paths};
}
function plannedOutputs(config,manifest){
 const p=manifest.hostOutputPlan;
 if(!p||Object.keys(p).sort().join(',')!=='createdAt,jobId,paths,source,sourceRoot,version'||p.version!==1||p.jobId!==manifest.jobId||p.source!==manifest.source||!Number.isSafeInteger(manifest.createdAt)||manifest.createdAt<1||!Number.isSafeInteger(p.createdAt)||p.createdAt<manifest.createdAt||p.createdAt>Date.now())throw Error('Original early host output plan required');
 const expected=[path.join(p.sourceRoot,'packages/host-app/.build/customer-controller-'+manifest.jobId),path.join(p.sourceRoot,'release/customer-'+manifest.jobId)];
 if(JSON.stringify(p.paths)!==JSON.stringify(expected))throw Error('Original host output plan paths changed');
 return recordOutputs(config,{id:manifest.jobId,sha:manifest.source},p.sourceRoot);
}
function outputVolumeUuid(root){
 const value=JSON.parse(require('node:child_process').execFileSync('/usr/bin/python3',[path.join(__dirname,'pipeline-output-volume.py'),root],{encoding:'utf8',timeout:10000,maxBuffer:4096}));
 if(value.version!==1||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value.volumeUuid))throw Error('Native output volume identity unavailable');
 return value.volumeUuid;
}
function capturePlannedOutputs(config,manifest){
 const owned=plannedOutputs(config,manifest),durable=process.platform==='darwin';
 return {...owned,version:durable?3:2,...(durable?{volumeUuid:outputVolumeUuid(owned.sourceRoot)}:{}),paths:owned.paths.map(item=>({...item,treeSha256:generatedTreeDigest(item.path,durable?0:item.dev)}))};
}
function verifyCapturedOutputs(config,manifest){
 const owned=manifest.hostOwnedOutputs,observed=plannedOutputs(config,manifest),durable=owned.version===3;
 if(Object.keys(owned).sort().join(',')!==(durable?'paths,sourceRoot,version,volumeUuid':'paths,sourceRoot,version')||owned.sourceRoot!==observed.sourceRoot||!Array.isArray(owned.paths)||owned.paths.length!==observed.paths.length)throw Error('Failed generated outputs changed');
 if(durable&&(process.platform!=='darwin'||outputVolumeUuid(owned.sourceRoot)!==owned.volumeUuid))throw Error('Failed output volume changed');
 const sourceDevice=fs.lstatSync(owned.sourceRoot).dev;
 for(let i=0;i<owned.paths.length;i++){
  const original=owned.paths[i],current=observed.paths[i];
  if(!original||Object.keys(original).sort().join(',')!=='dev,ino,path,treeSha256'||!Number.isSafeInteger(original.dev)||original.dev<0||!Number.isSafeInteger(original.ino)||original.ino<1||!/^[a-f0-9]{64}$/.test(original.treeSha256)||original.path!==current.path||original.ino!==current.ino||current.dev!==sourceDevice)throw Error('Failed generated outputs changed');
  // Legacy Darwin dev_t changes after reboot. Normalize only its serialization
  // label, retaining every original inode, mode, link, owner and content hash.
  // Traversal still rejects mounts and checks each current native device number.
  if(!durable&&current.dev!==original.dev&&process.platform!=='darwin')throw Error('Failed output volume changed');
  if(generatedTreeDigest(current.path,durable?0:original.dev)!==original.treeSha256)throw Error('Failed generated outputs changed');
 }
 return observed;
}
function generatedTreeDigest(root,deviceNumber){
 const base=fs.lstatSync(root),hash=crypto.createHash('sha256');let count=0,total=0;
 if(!base.isDirectory()||base.isSymbolicLink()||fs.realpathSync(root)!==root)throw Error('Canonical generated host tree required');
 if(deviceNumber===undefined)deviceNumber=base.dev;
 if(!Number.isSafeInteger(deviceNumber)||deviceNumber<0)throw Error('Invalid generated tree device label');
 const visit=file=>{const s=fs.lstatSync(file),relative=path.relative(root,file);
  if(++count>40000||s.dev!==base.dev||process.getuid&&s.uid!==process.getuid()||path.basename(file)==='.git')throw Error('Bounded original generated tree required');
  const identity=[relative,deviceNumber,s.ino,s.uid,s.mode,s.nlink];
  if(s.isSymbolicLink()){const link=fs.readlinkSync(file),resolved=path.relative(root,path.resolve(path.dirname(file),link));if(path.isAbsolute(link)||resolved.startsWith('..')||path.isAbsolute(resolved))throw Error('Generated host link escapes its output');hash.update(JSON.stringify([...identity,'link',link]));}
  else if(s.isDirectory()){hash.update(JSON.stringify([...identity,'directory']));for(const name of fs.readdirSync(file).sort())visit(path.join(file,name));}
  else if(s.isFile()){total+=s.size;if(total>16*1024**3)throw Error('Generated host bytes exceed bound');hash.update(JSON.stringify([...identity,'file',s.size,fileDigest(file)]));}
  else throw Error('Unknown generated host file');
 };visit(root);return hash.digest('hex');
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
async function retireFailedIntermediates(config,manifest,authorize,assertIdle,options={}){
 if(Object.keys(options).some(key=>key!=='dryRun')||options.dryRun!==undefined&&typeof options.dryRun!=='boolean')throw Error('Invalid failed host retention options');
 // Historical failures without an early absent-path plan are never adopted.
 if(!manifest.hostOutputPlan||!manifest.hostOwnedOutputs||![2,3].includes(manifest.hostOwnedOutputs.version))return [];
 const live=pid=>{if(!Number.isSafeInteger(pid)||pid<1)return true;try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}};
 if(manifest.buildMode!=='host-controller'||manifest.state!=='failed'||manifest.finished!==true||manifest.receiptDigest!==undefined||manifest.admittedAt!==undefined||live(manifest.ownerPid)||!Array.isArray(manifest.children)||manifest.children.length!==0)throw Error('Closed failed native host owner required');
 if(!ID.test(manifest.jobId)||!/^[a-f0-9]{40}$/.test(manifest.source)||!Number.isSafeInteger(manifest.hostOutputsClosedAt)||manifest.hostOutputsClosedAt<manifest.hostOutputPlan.createdAt||manifest.hostOutputsClosedAt>Date.now())throw Error('Original host native closure required');
 const {artifactRoot,buildWorkspace}=require('./pipeline-build-workspace.cjs'),root=artifactRoot(config),workspace=buildWorkspace(config,manifest.jobId);
 const original=metadata(workspace.manifest),owned=manifest.hostOwnedOutputs;
 if(sha(original)!==sha(JSON.stringify(manifest)+'\n')||manifest.outputs!==workspace.outputs||!Array.isArray(owned.paths)||owned.paths.length>2)throw Error('Exact original failed host manifest required');
 let nativeOutputs;const nativeVolume=process.platform==='darwin'?outputVolumeUuid(owned.sourceRoot):undefined;
 const assertUnused=()=>{
  const cp=require('node:child_process'),args=cp.execFileSync('/bin/ps',['-axo','args='],{encoding:'utf8',timeout:5000,maxBuffer:4*1024*1024});
  if(owned.paths.some(item=>args.includes(item.path)))throw Error('Failed output still referenced by a native process');
  for(const item of owned.paths){if(!fs.existsSync(item.path))continue;const result=cp.spawnSync('/usr/sbin/lsof',['-nP','-t','+D',item.path],{encoding:'utf8',timeout:20000,maxBuffer:65536});if(result.error||! [0,1].includes(result.status)||result.stdout.trim()||result.stderr.trim())throw Error('Failed output open-file inventory unconfirmed');}
 };
 const verify=(checkTrees=true)=>{
  assertIdle();assertUnused();if(sha(metadata(workspace.manifest))!==sha(original)||live(manifest.ownerPid))throw Error('Failed host custody changed');
  sourceOwner(config,owned.sourceRoot,manifest.source);
  // The reusable checkout advances after a closed build. Its unique job outputs
  // retain their original absent-path plan, inode/content digest and native pins.
  const lane=require('./pipeline-lane-layout.cjs').sourceLaneRoot(owned.sourceRoot,manifest.source);
  const reusable=lane&&owned.sourceRoot===path.join(lane,'reusable-v1','source');
  if(!reusable){const head=require('node:child_process').execFileSync('git',['-C',owned.sourceRoot,'rev-parse','HEAD'],{encoding:'utf8',timeout:5000,maxBuffer:4096}).trim();if(head!==manifest.source)throw Error('Failed source revision changed');}
  if(process.platform==='darwin'&&(outputVolumeUuid(owned.sourceRoot)!==nativeVolume||owned.version===3&&nativeVolume!==owned.volumeUuid))throw Error('Failed output volume changed');
  if(checkTrees){const captured=verifyCapturedOutputs(config,manifest);if(nativeOutputs&&JSON.stringify(captured)!==JSON.stringify(nativeOutputs))throw Error('Failed generated outputs changed');nativeOutputs=captured;}
  for(const dir of ['candidates','admitted-releases','uses']){
   const base=path.join(root,dir);if(!fs.existsSync(base))continue;const st=fs.lstatSync(base);if(!st.isDirectory()||st.isSymbolicLink()||fs.readdirSync(base).length>512)throw Error('Unknown artifact pin inventory');
   for(const name of fs.readdirSync(base)){
    if(name===manifest.jobId||name===manifest.jobId+'.json')throw Error('Failed host artifact is pinned');
    if(dir==='uses'){const value=JSON.parse(metadata(path.join(base,name)));if(value.releaseId===manifest.jobId)throw Error('Failed host release use retained');}
   }
  }
  const sealed=path.join(config.stateDirectory,'host-controller-releases');if(fs.existsSync(sealed)){
   const st=fs.lstatSync(sealed),names=fs.readdirSync(sealed);if(!st.isDirectory()||st.isSymbolicLink()||names.length>256)throw Error('Unknown sealed host pins');
   for(const name of names){if(name===manifest.jobId||name===manifest.jobId+'.json')throw Error('Failed host sealed bytes retained');if(name.endsWith('.json')){const binding=parseHostControllerUpdate(JSON.parse(metadata(path.join(sealed,name))));if(binding.sourceCommit===manifest.source||binding.releaseId===manifest.jobId)throw Error('Failed host source has sealed admission');}}
  }
  const baseline=config.runtimeRelease?.baselineRoot;if(typeof baseline==='string'&&(baseline.includes(manifest.jobId)||owned.paths.some(item=>baseline===item.path||baseline.startsWith(item.path+path.sep))))throw Error('Failed host baseline is pinned');
 };
 const auditRoot=path.join(config.stateDirectory,'automatic-retention');if(!options.dryRun)fs.mkdirSync(auditRoot,{recursive:true,mode:0o700});if(fs.existsSync(auditRoot)&&fs.realpathSync(auditRoot)!==auditRoot)throw Error('Canonical retention audit required');
 const receipt=path.join(auditRoot,manifest.jobId+'-host-intermediates.json');if(fs.existsSync(receipt))return [{jobId:manifest.jobId,action:'preserved',reason:'prior-host-retirement-intent'}];
 verify();
 // A native preview never creates an intent or confers canonical deletion authority.
 if(options.dryRun)return [{jobId:manifest.jobId,action:'native-preview-passed',requiresCanonicalRetirementAuthority:true}];
 const owner=await authorize();verify();
 const endpoint='https://pipelines.aglit.ai/api/pipeline/runner';
 const check=value=>{if(value.scope!=='host-intermediates'||value.jobId!==manifest.jobId||value.sha!==manifest.source||value.status!=='failed'||value.action!=='build'||value.authority!=='authenticated-pipeline-runner'||value.evidence!==endpoint+'#'+manifest.jobId||!Number.isFinite(value.observedAt)||Math.abs(Date.now()/1000-value.observedAt)>60)throw Error('Fresh failed host authority required');};check(owner);
 const capacity=()=>{const stat=fs.statfsSync(owned.sourceRoot,{bigint:true});return Number(stat.bavail*stat.bsize);};
 const evidence={version:1,jobId:manifest.jobId,source:manifest.source,manifestSha256:sha(original),owner,paths:owned.paths,nativePaths:nativeOutputs.paths,...(nativeVolume?{volumeUuid:nativeVolume}:{}),state:'intent',removed:[],createdAt:Date.now(),freeBytesBefore:capacity()};
 fs.writeFileSync(receipt,JSON.stringify(evidence)+'\n',{flag:'wx',mode:0o600});
 const persist=()=>{const tmp=receipt+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(evidence)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,receipt);};
 try{
  for(const item of owned.paths){
   check(await authorize());verify(false);
   const current=nativeOutputs.paths.find(row=>row.path===item.path),st=fs.lstatSync(item.path);if(!st.isDirectory()||st.isSymbolicLink()||st.dev!==current.dev||st.dev!==fs.lstatSync(owned.sourceRoot).dev||st.ino!==item.ino||generatedTreeDigest(item.path,owned.version===3?0:item.dev)!==item.treeSha256)throw Error('Failed output custody changed');
   fs.rmSync(item.path,{recursive:true});if(fs.existsSync(item.path))throw Error('Failed output removal incomplete');evidence.removed.push(item.path);persist();
  }
  evidence.state='verified';evidence.completedAt=Date.now();evidence.freeBytesAfter=capacity();evidence.netFreeBytes=evidence.freeBytesAfter-evidence.freeBytesBefore;persist();
 }catch(error){evidence.state='interrupted';evidence.error=error.message;persist();throw error;}
 return evidence.removed.map(file=>({jobId:manifest.jobId,path:file,action:'removed-closed-failed-host-intermediate'}));
}
async function assertSealedCapacity(config,registered,additionalBytes){
 const directory=path.join(config.stateDirectory,'host-controller-releases');
 if(!fs.existsSync(directory))return;
 const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(directory)!==directory)throw Error('Canonical sealed host store required');
 const names=fs.readdirSync(directory);if(names.length>256)throw Error('Sealed host store inventory bound reached; supported retirement required');
 for(const name of names){const item=fs.lstatSync(path.join(directory,name));if(item.isDirectory()&&(!ID.test(name)||!names.includes(name+'.json')))throw Error('Unsettled sealed host output retained; inspect original build');if(!item.isDirectory()&&!name.endsWith('.json'))throw Error('Unknown sealed host content retained');}
 const nativePlatform=process.platform==='darwin'?'mac':process.platform==='win32'?'win':undefined;
 if(!nativePlatform)throw Error('Native host retention platform required');
 let total=0;
 for(const name of names){if(!name.endsWith('.json'))continue;const receipt=metadata(path.join(directory,name)),binding=parseHostControllerUpdate(JSON.parse(receipt));
  if(name!==binding.releaseId+'.json')throw Error('Unknown sealed host receipt; preserve');
  if(process.platform==='darwin'&&binding.installers.win&&/^[A-Za-z]:\\/.test(binding.installers.win.installerPath)){
   // Imported Windows receipts retain their original native paths. Reuse the
   // strict read-only projection, including original host/configuration custody.
   const host=require('./pipeline-host-controller-update.cjs'),job={deploymentTarget:'host-controller',action:'canary',releaseId:binding.releaseId,receiptDigest:sha(receipt),sha:binding.sourceCommit,deviceIds:binding.deviceIds,...(binding.hostProducerAdmission?{hostProducerAdmission:binding.hostProducerAdmission}:{})};
   const projected=host.selectHostControllerUpdate(config,job,registered,config.stateDirectory);
   const artifact=await host.admitHostControllerInstaller(projected,'win',config.allowUnsignedWindows===true);artifact.assertUnchanged();total+=artifact.manifest.size;
  }else for(const [platform,item]of Object.entries(binding.installers)){
   const expected=path.join(directory,binding.releaseId,platform);if(path.dirname(item.manifestPath)!==expected||path.dirname(item.installerPath)!==expected)throw Error('Unknown sealed host payload; preserve');
   const raw=metadata(item.manifestPath,16384),value=JSON.parse(raw);if(sha(raw)!==item.manifestSha256||!Number.isSafeInteger(value.size)||value.size<1)throw Error('Unknown sealed host size; preserve');total+=value.size;
  }
 }
 // All native and imported receipts retain their custody checks and count
 // toward the shared byte/inventory bounds.
 // Current installed/pending/unknown releases are never deleted to make room;
 // retirement needs authoritative pins.
 if(total+additionalBytes>128*1024**3)throw Error('Sealed host retention budget reached; retire only an authoritatively inactive release');
}
module.exports={recordOutputs,planOutputs,capturePlannedOutputs,generatedTreeDigest,sourceOwner,retireFailedIntermediates,retireIntermediates,assertSealedCapacity};
