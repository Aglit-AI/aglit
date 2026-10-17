'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {inspectStoppedResourcePreparation}=require('./pipeline-resource-lifecycle.cjs');
for(const resourceId of ['testflight','google-play'])test(resourceId+': closed native preparation requires the original stopped occurrence and bound source lane',{skip:process.platform!=='darwin'},async()=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mobile-source-')));
 const config={repo:root+'/repo',stateDirectory:root+'/state',artifactDirectory:root+'/artifacts',releasePipelineDirectory:root+'/lanes'};
 const job={id:crypto.randomUUID(),action:'resource-release',resourceId,sha:'a'.repeat(40),lease:'fixture-only'};
 const lane=config.releasePipelineDirectory+'/mobile/'+(resourceId==='testflight'?'ios':'android')+'/darwin-arm64-node26',source=lane+'/sources/'+job.sha+'/source';
 fs.mkdirSync(source,{recursive:true,mode:0o700});
 const child=spawn(process.execPath,['-e',`(async()=>{const fs=require('fs'),{spawn}=require('child_process'),{once}=require('events');const i=JSON.parse(fs.readFileSync(0,'utf8')),m=require(i.module),w=m.beginResourceLifecycle(i.config,i.job);fs.mkdirSync(w.outputs,{mode:0o700});fs.writeFileSync(w.root+'/source-provenance.json','{}',{mode:0o600});m.recordResourceLane(w,{lane:i.lane,source:i.source});const c=spawn('/bin/sleep',['0.1']);const closed=once(c,'close'),occurrenceId=m.recordResourceChild(w,c.pid,true);const[exitCode,signal]=await closed;m.recordResourceChild(w,c.pid,false,{kind:'native-child-close',occurrenceId,pid:c.pid,exitCode,signal});m.markResourcePublicationPending(w);const updatedAt=Date.now();m.acknowledgeResourceCompletion(w,{success:false,completion:{job:{...i.job,state:'uncertain',updatedAt}}});m.finishResourceLifecycle(w);console.log(JSON.stringify({updatedAt}));setInterval(()=>{},1000);})().catch(e=>{console.error(e);process.exit(1)});`],{stdio:['pipe','pipe','pipe']});
 const closed=once(child,'close');let stderr='';child.stderr.on('data',c=>stderr+=c);child.stdin.end(JSON.stringify({module:require.resolve('./pipeline-resource-lifecycle.cjs'),config,job,lane,source}));let timeout;
 try{
  const message=await Promise.race([once(child.stdout,'data'),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Fixture startup timed out: '+stderr)),10000);})]);clearTimeout(timeout);
  const request={action:'reconcile',reconciliationTargetAction:'resource-release',resourceId,deviceIds:[],targetJobId:job.id,sha:job.sha,expectedUpdatedAt:JSON.parse(message[0]).updatedAt};
  assert.equal(inspectStoppedResourcePreparation(config,request,source),false,'live original owner');child.kill('SIGTERM');await closed;
  assert.equal(inspectStoppedResourcePreparation(config,request,source),true,'closed dependency child and stopped owner');
  assert.equal(inspectStoppedResourcePreparation(config,{...request,expectedUpdatedAt:request.expectedUpdatedAt+1},source),false,'exact completion revision');
  assert.equal(inspectStoppedResourcePreparation(config,request,lane+'/source'),false,'exact provenance source');
  const workspace=config.artifactDirectory+'/jobs/'+job.id,file=workspace+'/resource-lifecycle.json',original=fs.readFileSync(file);
  const changed=edit=>{const v=JSON.parse(original);edit(v);fs.writeFileSync(file,JSON.stringify(v),{mode:0o600});assert.equal(inspectStoppedResourcePreparation(config,request,source),false);fs.writeFileSync(file,original);};
  changed(v=>{v.observedChildren[0].pid=process.pid;});changed(v=>{v.observedChildren[0].closed=false;});changed(v=>{v.publication='settled';});changed(v=>{v.laneLock=lane+'/another/.build-lock';});changed(v=>{v.unknown=true;});
  fs.mkdirSync(lane+'/.build-lock',{mode:0o700});assert.equal(inspectStoppedResourcePreparation(config,request,source),false,'active lane');fs.rmdirSync(lane+'/.build-lock');
  fs.writeFileSync(workspace+'/unexpected','x');assert.equal(inspectStoppedResourcePreparation(config,request,source),false,'unknown retained evidence');fs.unlinkSync(workspace+'/unexpected');
  assert.equal(inspectStoppedResourcePreparation(config,request,source),true);
 }finally{clearTimeout(timeout);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');await closed;fs.rmSync(root,{recursive:true,force:true});}
});
