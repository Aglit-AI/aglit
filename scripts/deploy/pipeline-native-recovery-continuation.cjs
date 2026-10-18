'use strict';
// A publication continuation owns a fresh attempt. Its uncertain predecessors
// remain byte-for-byte evidence and never become replayable or terminal here.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {read,hash}=require('./pipeline-native-recovery-store.cjs');
const {validate}=require('./pipeline-native-recovery-contract.cjs');
const schema=require('../../packages/types/schema/pipeline-native-recovery-checkpoint.schema.json');
const listenerKeyOf=c=>JSON.stringify(['listenerJobId','listenerUpdatedAt','listenerDigest','listenerSource','listenerBuildPid','listenerBuildBirthDigest','listenerBuildPlanDigest'].map(key=>c[key]));
const listenerDigestOf=job=>{const {listenerContinuedBy,...checkpoint}=job;return hash(JSON.stringify(checkpoint));};
function parentContinuation(c){return {parentJobId:c.listenerJobId,parentUpdatedAt:c.listenerUpdatedAt,parentSource:c.listenerSource,parentBuildPid:c.listenerBuildPid,parentBuildBirthDigest:c.listenerBuildBirthDigest,parentBuildPlanDigest:c.listenerBuildPlanDigest,continuedAt:1};}
function verifyCheckpoint({checkpoint:c,config,configPath,root,store,source,snapshot,actor,targetJobId,sourceOnlyInstallation=false,successorJobId,visited=new Set(),expectedListenerKey}){
 validate(c,schema);
 if(visited.size>=4||visited.has(c.predecessorJobId))throw Error('Native continuation cycle or four-link limit reached');
 const listenerKey=listenerKeyOf(c);
 if(expectedListenerKey!==undefined&&listenerKey!==expectedListenerKey)throw Error('Native continuation changed its original listener checkpoint');
 visited=new Set(visited);visited.add(c.predecessorJobId);
 const bytes=read(store.jobFile(c.predecessorJobId)),old=store.get(c.predecessorJobId),e=old.workerExecution;
 if(hash(bytes)!==c.predecessorDigest||old.revision!==c.predecessorRevision||old.state!=='uncertain'||old.publication||old.listenerJobId||old.listenerExecution||old.source===source||!e||!Number.isSafeInteger(e.closedAt)||e.closedAt<e.startedAt||!Number.isInteger(e.exitCode)||e.exitCode===0||e.signal)throw Error('Exact closed uncertain native publication checkpoint required');
 const children=store.list().filter(j=>j.publicationContinuation?.predecessorJobId===old.id);
 if(children.length>1||children.length===1&&children[0].id!==successorJobId)throw Error('Original native checkpoint already has a different successor');
 if(targetJobId!==undefined&&targetJobId!==old.targetJobId)throw Error('Original publication target changed');
 if(actor&&old.actor.userId!==actor.userId)throw Error('Original recovery operator changed');
 try{process.kill(e.pid,0);throw Error('Original native publisher still exists');}catch(error){if(error.code!=='ESRCH')throw error;}
 const git=args=>execFileSync('git',['-C',root,...args],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
 if(git(['rev-parse',old.source+'^{tree}'])!==old.sourceTree)throw Error('Historical publication source changed');
 git(['merge-base','--is-ancestor',old.source,source]);
 require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root,config,configPath});
 if(snapshot){const p=snapshot.jobs?.find(j=>j.id===c.listenerJobId),u=p?.listenerUpdate;
  if(!p||listenerDigestOf(p)!==c.listenerDigest||p.updatedAt!==c.listenerUpdatedAt||p.state!=='uncertain'||p.sha!==c.listenerSource||p.listenerUpdateOnly!==true||u?.version!==2||u.state!=='build-ready'||u.revision!==3||u.buildNewPid!==c.listenerBuildPid||u.buildBirthDigest!==c.listenerBuildBirthDigest||u.oldPid!==null||u.newPid!==null||snapshot.jobs.some(j=>j.listenerContinuation?.parentJobId===p.id))throw Error('Canonical partial listener checkpoint changed');
 }
 if(!snapshot&&!sourceOnlyInstallation)throw Error('Fresh authenticated canonical listener checkpoint required');
 require('./pipeline-listener-update.cjs').verifyContinuation({source,sourceOnlyInstallation,authorization:{configurationPath:configPath,listenerContinuation:parentContinuation(c),continuationParentVerified:!!snapshot}},config);
 const prior=old.publicationContinuation?verifyCheckpoint({checkpoint:old.publicationContinuation,config,configPath,root,store,source,snapshot,actor:actor||old.actor,targetJobId:old.targetJobId,sourceOnlyInstallation,successorJobId:old.id,visited,expectedListenerKey:listenerKey}):undefined;
 if(prior){if(prior.predecessor.source===old.source)throw Error('Native continuation cannot repeat its predecessor source');git(['merge-base','--is-ancestor',prior.predecessor.source,old.source]);}
 return {predecessor:old,ancestorIds:[old.id,...(prior?.ancestorIds||[])]};
}
function resolvedPredecessor(store,old){
 try{
  let current=old;const visited=new Set();let listenerKey;
  for(let links=0;links<4;links++){
   if(visited.has(current.id)||current.state!=='uncertain'||current.publication||current.listenerJobId||current.listenerExecution) return false;
   visited.add(current.id);
   const e=current.workerExecution;if(!e||!Number.isInteger(e.exitCode)||e.exitCode===0||!Number.isSafeInteger(e.closedAt)||e.closedAt<e.startedAt||e.signal)return false;
   try{process.kill(e.pid,0);return false;}catch(error){if(error.code!=='ESRCH')return false;}
   const children=store.list().filter(j=>j.publicationContinuation?.predecessorJobId===current.id);if(children.length!==1)return false;
   const next=children[0],c=next.publicationContinuation;validate(c,schema);
   const key=listenerKeyOf(c);
   if(listenerKey!==undefined&&listenerKey!==key||c.predecessorDigest!==hash(read(store.jobFile(current.id)))||c.predecessorRevision!==current.revision||next.actor.userId!==old.actor.userId||next.targetJobId!==old.targetJobId||next.source===current.source)return false;
   listenerKey=key;
   const git=args=>execFileSync('git',['-C',next.sourceRoot,...args],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
   if(git(['rev-parse',current.source+'^{tree}'])!==current.sourceTree)return false;git(['merge-base','--is-ancestor',current.source,next.source]);
   if(next.state==='verified'&&next.publication){const completed=next.workerExecution;if(!completed||completed.exitCode!==0||completed.signal||!Number.isSafeInteger(completed.closedAt)||completed.closedAt<completed.startedAt)return false;const proof=require('./pipeline-native-recovery-publication.cjs').readProof(path.join(store.root,next.id,'publication.json'),{root:next.sourceRoot,jobId:next.id,source:next.source});return JSON.stringify(proof)===JSON.stringify(next.publication);}
   current=next;
  }
 }catch{/* Uncertain or malformed ancestry never releases ownership. */}
 return false;
}
// This releases no publication/dispatch authority and rewrites no historical
// record. It permits source-only consumer replacement after a published worker
// closed before a listener dispatch was recorded. Runtime ownership additionally
// requires a fresh complete authenticated cloud snapshot below.
// A verified closed publisher may await listener adoption without having dispatched
// it. Preserve that record under the same aged, closed native custody proofs.
function closedPublishedListenerClaim(store,job,config,source){
 try{
  const e=job.workerExecution;
  if(typeof source!=='string'||!/^[a-f0-9]{40}$/.test(source)||!['listeners-claiming','worker-published'].includes(job.state)||job.publicationContinuation||!job.publication||job.listenerJobId!==undefined||job.listenerExecution!==undefined||job.deviceId!=='6274c588cc041450'||job.physicalHost!=='allens-macbook-pro.tailnet.ts.net'||!Number.isSafeInteger(job.updatedAt)||Date.now()-job.updatedAt<600000||!e||e.exitCode!==0||e.signal!==null||!Number.isSafeInteger(e.closedAt)||e.closedAt<e.startedAt||e.closedAt>job.updatedAt||!Number.isSafeInteger(e.pid)||e.pid<1)return false;
  try{process.kill(e.pid,0);return false;}catch(error){if(error.code!=='ESRCH')return false;}
  if(fs.existsSync(path.join(store.root,job.id,'listeners.log'))||job.credentialDigests.length!==3||['commandCredentialPath','buildCredentialPath','ingressCredentialPath'].some((key,i)=>hash(read(config[key],32768))!==job.credentialDigests[i]))return false;
  const expected=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'release-tooling','runner-'+job.source,'source');
  if(job.sourceRoot!==expected||fs.realpathSync(expected)!==expected)return false;
  const git=args=>execFileSync('git',['-C',expected,...args],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
  if(git(['rev-parse','HEAD'])!==job.source||git(['rev-parse','HEAD^{tree}'])!==job.sourceTree)return false;git(['merge-base','--is-ancestor',job.source,source]);
  const owner=JSON.parse(read(path.join(path.dirname(expected),'source-owner.json')));
  if(!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,expected,owner))return false;
  const proof=require('./pipeline-native-recovery-publication.cjs').readProof(path.join(store.root,job.id,'publication.json'),{root:expected,jobId:job.id,source:job.source});
  return JSON.stringify(proof)===JSON.stringify(job.publication);
 }catch{return false;}
}
function unownedPublishedListenerClaim(store,job,config,fresh,source){
 if(!fresh?.actor||job.actor.userId!==fresh.actor.userId||!Number.isFinite(fresh.snapshotObservedAt)||performance.now()-fresh.snapshotObservedAt<0||performance.now()-fresh.snapshotObservedAt>=30000||!Array.isArray(fresh.snapshot?.jobs))return false;
 const active=fresh.snapshot.jobs.filter(j=>['queued','running','dispatching','uncertain'].includes(j.state));
 // snapshot's authoritative active query is oldest-first LIMIT100. A smaller
 // complete set proves no CURRENT owner; it never proves a claim never existed.
 if(active.length>=100||active.some(j=>typeof j.requestId!=='string'||!j.requestId||j.requestId==='native-listeners-'+job.id))return false;
 const closed=closedPublishedListenerClaim(store,job,config,source),age=performance.now()-fresh.snapshotObservedAt;
 return closed&&age>=0&&age<30000;
}
// A closed failed publisher has no replay authority. Source-only installation
// and a new authenticated request may preserve its UNKNOWN publication outcome.
function closedFailedPublisher(store,job,config,source){
 try{
  const e=job.workerExecution;
  if(typeof source!=='string'||!/^[a-f0-9]{40}$/.test(source)||source===job.source||job.state!=='uncertain'||job.publicationContinuation||job.publication!==undefined||job.listenerJobId!==undefined||job.listenerExecution!==undefined||job.deviceId!=='6274c588cc041450'||job.physicalHost!=='allens-macbook-pro.tailnet.ts.net'||!Number.isSafeInteger(job.updatedAt)||!e||!Number.isInteger(e.exitCode)||e.exitCode===0||e.signal!==null||!Number.isSafeInteger(e.startedAt)||!Number.isSafeInteger(e.closedAt)||e.closedAt<e.startedAt||e.closedAt>job.updatedAt||e.closedAt>Date.now()||!Number.isSafeInteger(e.pid)||e.pid<1)return false;
  try{process.kill(e.pid,0);return false;}catch(error){if(error.code!=='ESRCH')return false;}
  const present=name=>{try{fs.lstatSync(path.join(store.root,job.id,name));return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
  if(['listeners.log','publication.json'].some(present)||job.credentialDigests.length!==3||['commandCredentialPath','buildCredentialPath','ingressCredentialPath'].some((key,i)=>hash(read(config[key],32768))!==job.credentialDigests[i]))return false;
  const expected=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'release-tooling','runner-'+job.source,'source');
  if(job.sourceRoot!==expected||fs.realpathSync(expected)!==expected)return false;
  const git=args=>execFileSync('git',['-C',expected,...args],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
  if(git(['rev-parse','HEAD'])!==job.source||git(['rev-parse','HEAD^{tree}'])!==job.sourceTree)return false;git(['merge-base','--is-ancestor',job.source,source]);
  const owner=JSON.parse(read(path.join(path.dirname(expected),'source-owner.json')));
  return require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,expected,owner);
 }catch{return false;}
}
function unownedFailedPublisher(store,job,config,fresh,source){
 if(!fresh?.actor||job.actor.userId!==fresh.actor.userId||!Number.isFinite(fresh.snapshotObservedAt)||performance.now()-fresh.snapshotObservedAt<0||performance.now()-fresh.snapshotObservedAt>=30000||!Array.isArray(fresh.snapshot?.jobs))return false;
 const target=fresh.snapshot.jobs.find(j=>j.id===job.targetJobId),active=fresh.snapshot.jobs.filter(j=>['queued','running','dispatching','uncertain'].includes(j.state));
 if(!target||target.state!=='uncertain'||target.listenerUpdateOnly||target.resourceReceipt||active.length>=100||active.some(j=>typeof j.requestId!=='string'||!j.requestId||j.requestId==='native-listeners-'+job.id))return false;
 const closed=closedFailedPublisher(store,job,config,source),age=performance.now()-fresh.snapshotObservedAt;
 return closed&&age>=0&&age<30000;
}
function offeredContinuations(input){
 const {store,snapshot,actor}=input,offers=[];
 for(const old of store.list()){
  if(old.actor.userId!==actor.userId||old.state!=='uncertain'||store.list().some(j=>j.publicationContinuation?.predecessorJobId===old.id))continue;
  const target=snapshot.jobs?.find(j=>j.id===old.targetJobId);
  if(!target||target.state!=='uncertain'||target.listenerUpdateOnly||target.resourceReceipt)continue;
  for(const p of snapshot.jobs.filter(j=>j.listenerUpdateOnly&&!j.listenerContinuedBy&&j.state==='uncertain'&&j.listenerUpdate?.state==='build-ready'))try{
   const h=JSON.parse(read(path.join(input.config.stateDirectory,'listener-handoffs',p.id+'-build.json'))),u=p.listenerUpdate;
   const checkpoint={predecessorJobId:old.id,predecessorRevision:old.revision,predecessorDigest:hash(read(store.jobFile(old.id))),listenerJobId:p.id,listenerUpdatedAt:p.updatedAt,listenerDigest:listenerDigestOf(p),listenerSource:p.sha,listenerBuildPid:u.buildNewPid,listenerBuildBirthDigest:u.buildBirthDigest,listenerBuildPlanDigest:h.planDigest};
   verifyCheckpoint({...input,checkpoint});offers.push({checkpoint,targetJobId:target.id,targetUpdatedAt:target.updatedAt});
  }catch{/* No eligibility is inferred when exact custody is unavailable. */}
 }
 return offers;
}
module.exports={verifyCheckpoint,offeredContinuations,resolvedPredecessor,closedPublishedListenerClaim,unownedPublishedListenerClaim,closedFailedPublisher,unownedFailedPublisher};
