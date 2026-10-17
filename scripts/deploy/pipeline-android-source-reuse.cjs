'use strict';
// Admit a new authorized attempt, preserving the original failed occurrence.
// Empty output alone is insufficient: prove the frozen pre-upload adapter,
// provenance, closed native occurrence and unchanged private custody together.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const admissionSchema=require('./pipeline-android-source-admission.schema.json');
const hash=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
function privateBytes(file){
 const stamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>65536||(stat.mode&0o077)||stat.uid!==process.getuid()||fs.realpathSync(file)!==file)throw Error('Private Android custody required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=Buffer.alloc(65537);let count=0,n;while(count<bytes.length&&(n=fs.readSync(fd,bytes,count,bytes.length-count,null))>0)count+=n;if(count!==stat.size||stamp(stat)!==stamp(fs.fstatSync(fd))||stamp(stat)!==stamp(fs.lstatSync(file)))throw Error('Android custody changed');return bytes.subarray(0,count);}finally{fs.closeSync(fd);}
}
function privateDirectory(directory){const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)||s.uid!==process.getuid()||fs.realpathSync(directory)!==directory)throw Error('Private Android directory required');return [s.dev,s.ino,s.mode,s.uid].join(':');}
function absent(pid){try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')return;throw e;}throw Error('Original Android process remains present');}
function noReference(executable,args){const r=spawnSync(executable,args,{encoding:'utf8',timeout:10000,maxBuffer:65536});if(r.error||r.status!==1||r.stdout||r.stderr)throw Error('Android native references remain active or unknown');}
function readClosedAndroidOccurrence(config,source,file,value,verifyFrozen){
 if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('Native Android source inspection required');
 const {buildWorkspace}=require('./pipeline-build-workspace.cjs'),workspace=buildWorkspace(config,value.jobId);
 if(file!==path.join(workspace.root,'resource-lifecycle.json'))throw Error('Original Android lifecycle path required');
 const bytes=privateBytes(file),original=require('./pipeline-resource-lifecycle.cjs').readResourceLifecycle(workspace);
 if(JSON.stringify(original)!==JSON.stringify(value)||original.resourceId!=='google-play'||original.sourceRoot!==source||!original.finished||!original.completionAcknowledged||original.success!==false||!['uncertain','failed'].includes(original.completionProof?.state)||!['unknown','pending'].includes(original.publication)||original.publicationSettlement!==null||original.retainedReceipt!==null||original.children.length||original.observedChildren.some(c=>!c.closed)||original.owner.birth==='unknown'||!Number.isSafeInteger(original.executionFinishedAt)||original.executionFinishedAt<original.createdAt)throw Error('Closed acknowledged Android failure required');
 const abi=`${process.platform}-${process.arch}-node${process.versions.node.split('.')[0]}`;
 const lane=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'mobile/android',abi);
 if(original.laneLock!==path.join(lane,'.build-lock')||!require('./pipeline-lane-layout.cjs').laneSourceMatches(lane,source,original.source)||fs.realpathSync(source)!==source||!fs.lstatSync(path.join(source,'.git')).isDirectory())throw Error('Original canonical Android lane required');
 const directories=[workspace.root,workspace.outputs],directoryStamps=directories.map(privateDirectory);
 if(fs.readdirSync(workspace.root).sort().join(',')!=='outputs,resource-lifecycle.json,source-provenance.json'||fs.readdirSync(workspace.outputs).length)throw Error('Android preparation or unknown files retained');
 const provenanceFile=path.join(workspace.root,'source-provenance.json'),provenanceBytes=privateBytes(provenanceFile),provenance=JSON.parse(provenanceBytes);
 const ownerFile=path.join(path.dirname(source),'source-owner.json'),ownerBytes=privateBytes(ownerFile);
 if(Object.keys(provenance).sort().join(',')!=='jobId,sourceCommit,sourceRoot,sourceTree,version'||provenance.version!==1||provenance.jobId!==original.jobId||provenance.sourceCommit!==original.source||provenance.sourceRoot!==source||!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,JSON.parse(ownerBytes)))throw Error('Frozen Android provenance required');
 const git=revision=>execFileSync('git',['--no-optional-locks','-C',source,'rev-parse',revision],{encoding:'utf8',timeout:5000,maxBuffer:4096}).trim();
 const assertClosed=()=>{
  absent(original.owner.pid);for(const child of original.observedChildren)absent(child.pid);
  if(directories.some((directory,i)=>privateDirectory(directory)!==directoryStamps[i])||fs.readdirSync(workspace.root).sort().join(',')!=='outputs,resource-lifecycle.json,source-provenance.json')throw Error('Android preparation directory changed');
  if(!privateBytes(file).equals(bytes)||!privateBytes(provenanceFile).equals(provenanceBytes)||!privateBytes(ownerFile).equals(ownerBytes)||fs.readdirSync(workspace.outputs).length||verifyFrozen&&(git('HEAD')!==original.source||git('HEAD^{tree}')!==provenance.sourceTree||!require('./pipeline-android-preparation-proof.cjs').closedAndroidLeaseQualified(source)))throw Error('Android pre-upload custody changed or bundle retained');
 };
 assertClosed();
 noReference('/usr/bin/pgrep',['-f',original.jobId]);
 noReference('/usr/sbin/lsof',['-nP','-a','-d','cwd','-Fpn','--',source]);
 noReference('/usr/sbin/lsof',['-nP','+D',workspace.outputs,'-Fpn']);
 assertClosed();
 return {originalJobId:original.jobId,originalSource:original.source,completionUpdatedAt:original.completionProof.updatedAt,lifecycleSha256:hash(bytes),provenanceSha256:hash(provenanceBytes),ownerSha256:hash(ownerBytes)};
}
// A later checkout may legitimately replace mutable cache bytes. Retain a separate,
// immutable source-custody receipt before that first checkout; it grants no
// publication authority and never changes the original lifecycle or provider state.
function readClosedAndroidPreparation(config,source,file,value){return readClosedAndroidOccurrence(config,source,file,value,true);}
function sourceAdmissionPath(config,jobId){privateDirectory(config.stateDirectory);return path.join(config.stateDirectory,'android-source-admissions',jobId+'.json');}
function validateSourceAdmission(value,source,original){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==admissionSchema.required.slice().sort().join(','))throw Error('Invalid Android source admission fields');
 for(const [key,rule]of Object.entries(admissionSchema.properties)){
  const v=value[key];
  if(Object.hasOwn(rule,'const')&&v!==rule.const||rule.type==='string'&&(typeof v!=='string'||rule.pattern&&!new RegExp(rule.pattern).test(v)||rule.minLength&&v.length<rule.minLength||rule.maxLength&&v.length>rule.maxLength)||rule.type==='integer'&&(!Number.isSafeInteger(v)||v<rule.minimum))throw Error('Invalid Android source admission value');
 }
 if(value.sourceRoot!==source||value.originalJobId!==original.jobId||value.originalSource!==original.source||value.admittingJobId===original.jobId||value.admittedAt<original.executionFinishedAt||value.admittedAt>Date.now()+120000)throw Error('Android source admission binding changed');
 return value;
}
function readSourceAdmission(config,source,original){
 const file=sourceAdmissionPath(config,original.jobId);
 try{privateDirectory(path.dirname(file));return validateSourceAdmission(JSON.parse(privateBytes(file)),source,original);}catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function admissionMatchesFacts(admission,facts){return Object.entries(facts).every(([key,value])=>admission[key]===value);}
function liveAndroidAdmission(value,job){return value?.authorized===true&&value.listenerUpdateOnly===false&&value.sourceSha===job.sha&&value.flowId==='mobile'&&value.resourceId==='google-play';}
async function assertClosedAndroidSourceReusable(config,source,file,value,{job,authorize}={}){
 if(job?.action!=='resource-release'||job.resourceId!=='google-play'||job.flowId!=='mobile'||job.channel!=='production'||job.state!=='running'||typeof job.lease!=='string'||!job.lease||job.listenerUpdateOnly===true||job.id===value.jobId||typeof authorize!=='function')throw Error('Live Android release admission required');
 if(!liveAndroidAdmission(await authorize(),job))throw Error('Authenticated Android source admission unavailable');
 const ownerFile=path.join(path.dirname(path.dirname(source)),'.build-lock','owner.json'),ownerBytes=privateBytes(ownerFile),owner=JSON.parse(ownerBytes);
 if(Object.keys(owner).sort().join(',')!=='jobId,pid,source'||owner.jobId!==job.id||owner.source!==job.sha||owner.pid!==process.pid)throw Error('Current exclusive Android lane owner required');
 const previous=readSourceAdmission(config,source,value);
 const before=readClosedAndroidOccurrence(config,source,file,value,!previous);
 if(previous&&!admissionMatchesFacts(previous,before))throw Error('Original admitted Android custody changed');
 if(!liveAndroidAdmission(await authorize(),job)||!privateBytes(ownerFile).equals(ownerBytes))throw Error('Android release admission changed');
 if(JSON.stringify(readClosedAndroidOccurrence(config,source,file,value,!previous))!==JSON.stringify(before)||!privateBytes(ownerFile).equals(ownerBytes)||!liveAndroidAdmission(await authorize(),job))throw Error('Android source custody or admission changed');
 if(previous){if(JSON.stringify(readSourceAdmission(config,source,value))!==JSON.stringify(previous))throw Error('Android source admission changed');return;}
 const receipt={version:1,kind:'aglit-android-source-admission-v1',sourceRoot:source,...before,admittingJobId:job.id,admittingSource:job.sha,admittingLeaseSha256:hash(job.lease),admittedAt:Date.now()};
 validateSourceAdmission(receipt,source,value);
 const receiptFile=sourceAdmissionPath(config,value.jobId);fs.mkdirSync(path.dirname(receiptFile),{recursive:true,mode:0o700});privateDirectory(path.dirname(receiptFile));
 fs.writeFileSync(receiptFile,JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
}
module.exports={assertClosedAndroidSourceReusable,readClosedAndroidPreparation};
