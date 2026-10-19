'use strict';
// A reusable checkout must not overwrite the frozen preparation of an unsettled
// publication. Retain it and queue recovery instead of allocating another copy.
const fs = require('node:fs'), path = require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
function readBytes(file) {
 const stat=fs.lstatSync(file),stamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>65536||stat.mode&0o077||process.getuid&&stat.uid!==process.getuid()||fs.realpathSync(file)!==file)throw Error('Protected Pipeline source custody required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=Buffer.alloc(65537);let count=0,n;while(count<bytes.length&&(n=fs.readSync(fd,bytes,count,bytes.length-count,null))>0)count+=n;if(count!==stat.size||stamp(stat)!==stamp(fs.fstatSync(fd))||stamp(stat)!==stamp(fs.lstatSync(file)))throw Error('Pipeline source custody changed');return bytes.subarray(0,count);}finally{fs.closeSync(fd);}
}
function read(file){return JSON.parse(readBytes(file));}
function sourceReusable(value) {
  return value.finished === true && value.completionAcknowledged === true && value.children?.length === 0 &&
    ((value.success === true && value.completionProof?.state === 'succeeded' && value.publication === 'settled' && value.publicationSettlement?.outcome === 'settled-success') ||
     (value.success === false && value.completionProof?.state === 'failed' && value.publication === 'unknown'));
}
function liveWorkerAdmission(value,job){
 return value?.authorized===true&&value.listenerUpdateOnly===false&&value.sourceSha===job.sha&&value.flowId==='public-api'&&value.resourceId==='public-worker';
}
function noNativeReference(executable,args){
 const r=spawnSync(executable,args,{encoding:'utf8',timeout:5000,maxBuffer:65536});
 if(r.error||r.status!==1||r.stdout||r.stderr)throw Error('Original Worker references remain active or unknown');
}
function processAbsent(pid){try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return;throw error;}throw Error('Original Worker occurrence remains present');}
// Legacy Pages successes have a native completion ACK but no Worker settlement.
// A fresh website lease may reuse their source only while both fixed public
// endpoints still attest the old revision. This never rewrites the old outcome.
async function assertCompletedWebsiteSourceReusable(config,source,file,value,{job,authorize}={}){
 const admitted=async()=>{
  const a=await authorize();
  if(a?.authorized!==true||a.listenerUpdateOnly!==false||a.sourceSha!==job.sha||a.flowId!=='web'||a.resourceId!=='website')throw Error('Authenticated website source admission unavailable');
 };
 if(process.platform!=='darwin'||process.arch!=='arm64'||job?.action!=='resource-release'||job.resourceId!=='website'||job.flowId!=='web'||job.channel!=='production'||job.state!=='running'||typeof job.lease!=='string'||!job.lease||job.listenerUpdateOnly===true||job.id===value.jobId||job.sha===value.source||typeof authorize!=='function')throw Error('A live distinct-source website admission is required');
 await admitted();
 const {buildWorkspace}=require('./pipeline-build-workspace.cjs'),workspace=buildWorkspace(config,value.jobId);
 const originalBytes=readBytes(file),original=require('./pipeline-resource-lifecycle.cjs').readResourceLifecycle(workspace);
 if(JSON.stringify(original)!==JSON.stringify(value)||file!==path.join(workspace.root,'resource-lifecycle.json')||original.resourceId!=='website'||original.sourceRoot!==source||!original.finished||original.success!==true||!original.completionAcknowledged||original.completionProof?.state!=='succeeded'||original.publication!=='pending'||original.publicationSettlement!==null||!original.retainedReceipt||original.children.length||!original.observedChildren.length||original.observedChildren.some(c=>!c.closed)||!Number.isSafeInteger(original.executionFinishedAt)||original.executionFinishedAt<original.createdAt||original.owner.birth==='unknown')throw Error('Original acknowledged website lifecycle required');
 const lane=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'web/site',`${process.platform}-${process.arch}-node${process.versions.node.split('.')[0]}`);
 if(original.laneLock!==path.join(lane,'.build-lock')||!require('./pipeline-lane-layout.cjs').laneSourceMatches(lane,source,original.source)||fs.realpathSync(source)!==source)throw Error('Original canonical website source required');
 const lockFile=path.join(lane,'.build-lock','owner.json'),lockBytes=readBytes(lockFile),owner=JSON.parse(lockBytes);
 const sourceOwnerFile=path.join(path.dirname(source),'source-owner.json'),sourceOwnerBytes=readBytes(sourceOwnerFile);
 if(Object.keys(owner).sort().join(',')!=='jobId,pid,source'||owner.jobId!==job.id||owner.source!==job.sha||owner.pid!==process.pid||!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,JSON.parse(sourceOwnerBytes)))throw Error('Current exclusive website source owner required');
 const provenanceFile=path.join(workspace.root,'source-provenance.json'),provenanceBytes=readBytes(provenanceFile),provenance=JSON.parse(provenanceBytes);
 const git=args=>execFileSync('git',['--no-optional-locks','-C',source,...args],{encoding:'utf8',timeout:5000,maxBuffer:4096}).trim();
 if(provenance.version!==1||provenance.jobId!==original.jobId||provenance.sourceRoot!==source||provenance.sourceCommit!==original.source||git(['rev-parse','HEAD'])!==original.source||git(['rev-parse','HEAD^{tree}'])!==provenance.sourceTree)throw Error('Original website source provenance changed');
 const receiptFile=path.join(workspace.root,original.retainedReceipt.file),receiptBytes=readBytes(receiptFile),receipt=JSON.parse(receiptBytes);
 if(original.retainedReceipt.file!=='resource-completion-receipt.json'||receiptBytes.length!==original.retainedReceipt.bytes||require('node:crypto').createHash('sha256').update(receiptBytes).digest('hex')!==original.retainedReceipt.sha256||receipt.version!==1||receipt.jobId!==original.jobId||receipt.sha!==original.source||receipt.resourceId!=='website'||receipt.evidence!=='Cloudflare Pages publication completed for exact source '+original.source+'; credential scan passed'||!Array.isArray(receipt.artifacts)||receipt.artifacts.length)throw Error('Original native website receipt required');
 const closed=()=>{
  processAbsent(original.owner.pid);for(const child of original.observedChildren)processAbsent(child.pid);
  for(const [f,b]of [[file,originalBytes],[lockFile,lockBytes],[sourceOwnerFile,sourceOwnerBytes],[provenanceFile,provenanceBytes],[receiptFile,receiptBytes]])if(!readBytes(f).equals(b))throw Error('Website source custody changed');
  if(git(['rev-parse','HEAD'])!==original.source)throw Error('Original website source changed');
  noNativeReference('/usr/bin/pgrep',['-f',original.jobId]);
  noNativeReference('/usr/sbin/lsof',['-nP','-a','-d','cwd','-Fpn','--',source]);
  noNativeReference('/usr/sbin/lsof',['-nP','+D',workspace.outputs,'-Fpn']);
 };
 closed();
 for(const url of ['https://aglit.ai/release.json','https://aglit-home.pages.dev/release.json']){
  const response=await fetch(url,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
  if(!response.ok||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||''))throw Error('Original website publication unavailable');
  const reader=response.body.getReader();let length=0;const chunks=[];
  try{for(;;){const {done,value:chunk}=await reader.read();if(done)break;length+=chunk.length;if(length>2048)throw Error('Website publication proof exceeds bound');chunks.push(chunk);}}finally{await reader.cancel();}
  const publicRelease=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(Object.keys(publicRelease).sort().join(',')!=='entry,revision,version'||publicRelease.version!==1||publicRelease.entry!=='website'||publicRelease.revision!==original.source)throw Error('Original public website revision changed');
 }
 await admitted();closed();
}
async function assertDistinctWorkerSourceReusable(config,source,file,value,{job,authorize}={}){
 if(process.platform!=='darwin'||process.arch!=='arm64'||job?.action!=='resource-release'||job.resourceId!=='public-worker'||job.flowId!=='public-api'||job.state!=='running'||typeof job.lease!=='string'||!job.lease||job.listenerUpdateOnly===true||job.id===value.jobId||job.sha===value.source||typeof authorize!=='function')throw Error('A live distinct-source Worker admission is required');
 if(!liveWorkerAdmission(await authorize(),job))throw Error('Authenticated Worker source admission unavailable');
 const {buildWorkspace}=require('./pipeline-build-workspace.cjs'),workspace=buildWorkspace(config,value.jobId);
 const lifecycle=require('./pipeline-resource-lifecycle.cjs');
 const originalBytes=readBytes(file),original=lifecycle.readResourceLifecycle(workspace);
 const acknowledged=original.completionAcknowledged===true&&original.success===false&&['uncertain','failed'].includes(original.completionProof?.state);
 // The live distinct-source admission follows backend read-only quarantine
 // verification. A lost completion reply still requires every native closure
 // and immutable snapshot proof below; it never implies acknowledgement,
 // successful compilation or publication settlement for the original attempt.
 const unacknowledged=original.completionAcknowledged===false&&original.success===null&&original.completionProof===null&&original.retainedReceipt===null&&Number.isSafeInteger(original.executionFinishedAt)&&original.executionFinishedAt<=Date.now();
 if(JSON.stringify(original)!==JSON.stringify(value)||file!==path.join(workspace.root,'resource-lifecycle.json')||original.resourceId!=='public-worker'||original.sourceRoot!==source||original.finished!==true||!(acknowledged||unacknowledged)||!['unknown','pending'].includes(original.publication)||original.publicationSettlement!==null||original.children.length||!original.observedChildren.length||original.observedChildren.some(child=>!child.closed)||!Number.isSafeInteger(original.executionFinishedAt)||original.executionFinishedAt<original.createdAt||original.owner.birth==='unknown')throw Error('Original closed Worker lifecycle required');
 const abi=`${process.platform}-${process.arch}-node${process.versions.node.split('.')[0]}`;
 const lane=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'public-api',abi);
 if(original.laneLock!==path.join(lane,'.build-lock')||!require('./pipeline-lane-layout.cjs').laneSourceMatches(lane,source,original.source)||fs.realpathSync(source)!==source)throw Error('Original canonical Worker source lane required');
 const currentOwnerFile=path.join(lane,'.build-lock','owner.json'),currentOwnerBytes=readBytes(currentOwnerFile),sourceOwnerFile=path.join(path.dirname(source),'source-owner.json'),sourceOwnerBytes=readBytes(sourceOwnerFile);
 const owner=read(currentOwnerFile);
 if(Object.keys(owner).sort().join(',')!=='jobId,pid,source'||owner.jobId!==job.id||owner.source!==job.sha||owner.pid!==process.pid||!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,read(sourceOwnerFile)))throw Error('Current exclusive native source owner required');
 const head=()=>execFileSync('git',['--no-optional-locks','-C',source,'rev-parse','HEAD'],{encoding:'utf8',timeout:5000,maxBuffer:4096}).trim(),originalHead=head();
 const provenancePath=path.join(workspace.root,'source-provenance.json'),provenanceBytes=readBytes(provenancePath);
 if(!/^[a-f0-9]{40}$/.test(originalHead))throw Error('Frozen Worker source identity unavailable');
 const assertClosed=()=>{
  processAbsent(original.owner.pid);for(const child of original.observedChildren)processAbsent(child.pid);
  if(!readBytes(file).equals(originalBytes)||!readBytes(currentOwnerFile).equals(currentOwnerBytes)||!readBytes(sourceOwnerFile).equals(sourceOwnerBytes)||!readBytes(provenancePath).equals(provenanceBytes)||head()!==originalHead)throw Error('Worker source custody changed');
 };
 assertClosed();
 noNativeReference('/usr/bin/pgrep',['-f',original.jobId]);
 noNativeReference('/usr/sbin/lsof',['-nP','-a','-d','cwd','-Fpn','--',source]);
 noNativeReference('/usr/sbin/lsof',['-nP','+D',workspace.outputs,'-Fpn']);
 // This pure reader proves the independent immutable snapshot, not publication
 // settlement or a fabricated reconciliation assignment.
 const retainer=require('./pipeline-web-retained-preparation.cjs'),args={root:source,output:workspace.outputs,jobId:original.jobId,sha:original.source,gitRoot:source};
 if(!fs.existsSync(path.join(workspace.outputs,'failed-web-preparation'))){
  // An install can fail before the resource adapter retains anything. Preserve
  // the bytes observed in this exact old checkout before the new one advances.
  await retainer.retainClosedWebPreparation({...args,job,authorize,assertClosed:()=>{
   assertClosed();
   noNativeReference('/usr/bin/pgrep',['-f',original.jobId]);
   noNativeReference('/usr/sbin/lsof',['-nP','-a','-d','cwd','-Fpn','--',source]);
   noNativeReference('/usr/sbin/lsof',['-nP','+D',workspace.outputs,'-Fpn']);
  }});
 }
 const readArtifacts=()=>retainer.readRetainedWebArtifacts(args);
 const retained=readArtifacts();if(retained.artifactCount<1)throw Error('Original retained Worker preparation required');
 assertClosed();
 if(!liveWorkerAdmission(await authorize(),job))throw Error('Worker source admission changed');
 noNativeReference('/usr/bin/pgrep',['-f',original.jobId]);
 noNativeReference('/usr/sbin/lsof',['-nP','-a','-d','cwd','-Fpn','--',source]);
 noNativeReference('/usr/sbin/lsof',['-nP','+D',workspace.outputs,'-Fpn']);
 if(JSON.stringify(readArtifacts())!==JSON.stringify(retained))throw Error('Retained Worker snapshot changed');
 assertClosed();
}
async function assertSourceReusable(config, source, jobId, admission) {
  const { artifactRoot } = require('./pipeline-build-workspace.cjs');
  const root = path.join(artifactRoot(config), 'jobs');
  if (!fs.existsSync(root)) return;
  const directory = fs.lstatSync(root);
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw Error('Protected Pipeline job directory required');
  const jobs = fs.readdirSync(root, { withFileTypes: true });
  if (jobs.length > 1024) throw Error('Pipeline receipt inventory reached its bound; no new source allocated');
  for (const entry of jobs) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(entry.name) || entry.name === jobId) continue;
    const file = path.join(root, entry.name, 'resource-lifecycle.json');
    if (!fs.existsSync(file)) continue;
    const value = read(file);
    if (value.sourceRoot === source && !sourceReusable(value)) {
      try{
       if(value.resourceId==='website')await assertCompletedWebsiteSourceReusable(config,source,file,value,admission);
       else if(value.resourceId==='google-play')await require('./pipeline-android-source-reuse.cjs').assertClosedAndroidSourceReusable(config,source,file,value,admission);
       else await assertDistinctWorkerSourceReusable(config,source,file,value,admission);
      }
      catch{throw Error('Pipeline source retained for an unsettled publication; reconcile its original job before reusing this lane');}
    }
  }
}
module.exports = { assertSourceReusable, sourceReusable, liveWorkerAdmission };
