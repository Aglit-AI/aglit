'use strict';
// A publication continuation owns a fresh attempt. Its uncertain predecessors
// remain byte-for-byte evidence and never become replayable or terminal here.
const path=require('node:path'),{execFileSync}=require('node:child_process');
const {read,hash}=require('./pipeline-native-recovery-store.cjs');
const {validate}=require('./pipeline-native-recovery-contract.cjs');
const schema=require('../../packages/types/schema/pipeline-native-recovery-checkpoint.schema.json');
function parentContinuation(c){return {parentJobId:c.listenerJobId,parentUpdatedAt:c.listenerUpdatedAt,parentSource:c.listenerSource,parentBuildPid:c.listenerBuildPid,parentBuildBirthDigest:c.listenerBuildBirthDigest,parentBuildPlanDigest:c.listenerBuildPlanDigest,continuedAt:1};}
function verifyCheckpoint({checkpoint:c,config,configPath,root,store,source,snapshot,actor,targetJobId,sourceOnlyInstallation=false}){
 validate(c,schema);
 const bytes=read(store.jobFile(c.predecessorJobId)),old=store.get(c.predecessorJobId),e=old.workerExecution;
 if(hash(bytes)!==c.predecessorDigest||old.revision!==c.predecessorRevision||old.state!=='uncertain'||old.publication||old.listenerJobId||old.listenerExecution||old.publicationContinuation||old.source===source||!e||!Number.isSafeInteger(e.closedAt)||e.closedAt<e.startedAt||!Number.isInteger(e.exitCode)||e.exitCode===0||e.signal)throw Error('Exact closed uncertain native publication checkpoint required');
 if(targetJobId!==undefined&&targetJobId!==old.targetJobId)throw Error('Original publication target changed');
 if(actor&&old.actor.userId!==actor.userId)throw Error('Original recovery operator changed');
 try{process.kill(e.pid,0);throw Error('Original native publisher still exists');}catch(error){if(error.code!=='ESRCH')throw error;}
 const git=args=>execFileSync('git',['-C',root,...args],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
 if(git(['rev-parse',old.source+'^{tree}'])!==old.sourceTree)throw Error('Historical publication source changed');
 git(['merge-base','--is-ancestor',old.source,source]);
 require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root,config,configPath});
 if(snapshot){const p=snapshot.jobs?.find(j=>j.id===c.listenerJobId),u=p?.listenerUpdate;
  if(!p||hash(JSON.stringify(p))!==c.listenerDigest||p.updatedAt!==c.listenerUpdatedAt||p.state!=='uncertain'||p.sha!==c.listenerSource||p.listenerUpdateOnly!==true||u?.version!==2||u.state!=='build-ready'||u.revision!==3||u.buildNewPid!==c.listenerBuildPid||u.buildBirthDigest!==c.listenerBuildBirthDigest||u.oldPid!==null||u.newPid!==null||snapshot.jobs.some(j=>j.listenerContinuation?.parentJobId===p.id))throw Error('Canonical partial listener checkpoint changed');
 }
 if(!snapshot&&!sourceOnlyInstallation)throw Error('Fresh authenticated canonical listener checkpoint required');
 require('./pipeline-listener-update.cjs').verifyContinuation({source,sourceOnlyInstallation,authorization:{configurationPath:configPath,listenerContinuation:parentContinuation(c),continuationParentVerified:!!snapshot}},config);
 return old;
}
function resolvedPredecessor(store,old){
 const matches=store.list().filter(j=>j.publicationContinuation?.predecessorJobId===old.id);
 return old.state==='uncertain'&&matches.length===1&&matches[0].state==='verified'&&!!matches[0].publication&&matches[0].publicationContinuation.predecessorDigest===hash(read(store.jobFile(old.id)));
}
function offeredContinuations(input){
 const {store,snapshot,actor}=input,offers=[];
 for(const old of store.list()){
  if(old.actor.userId!==actor.userId||old.state!=='uncertain'||store.list().some(j=>j.publicationContinuation?.predecessorJobId===old.id))continue;
  const target=snapshot.jobs?.find(j=>j.id===old.targetJobId);
  if(!target||target.state!=='uncertain'||target.listenerUpdateOnly||target.resourceReceipt)continue;
  for(const p of snapshot.jobs.filter(j=>j.listenerUpdateOnly&&j.state==='uncertain'&&j.listenerUpdate?.state==='build-ready'))try{
   const h=JSON.parse(read(path.join(input.config.stateDirectory,'listener-handoffs',p.id+'-build.json'))),u=p.listenerUpdate;
   const checkpoint={predecessorJobId:old.id,predecessorRevision:old.revision,predecessorDigest:hash(read(store.jobFile(old.id))),listenerJobId:p.id,listenerUpdatedAt:p.updatedAt,listenerDigest:hash(JSON.stringify(p)),listenerSource:p.sha,listenerBuildPid:u.buildNewPid,listenerBuildBirthDigest:u.buildBirthDigest,listenerBuildPlanDigest:h.planDigest};
   verifyCheckpoint({...input,checkpoint});offers.push({checkpoint,targetJobId:target.id,targetUpdatedAt:target.updatedAt});
  }catch{/* No eligibility is inferred when exact custody is unavailable. */}
 }
 return offers;
}
module.exports={verifyCheckpoint,offeredContinuations,resolvedPredecessor};
