'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {inspectStoppedResourcePreflight}=require('./pipeline-resource-lifecycle.cjs');
test('recover only an empty acknowledged preflight after its original owner exits',{skip:process.platform!=='darwin'},async()=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mobile-preflight-')));
 const config={repo:root+'/repo',stateDirectory:root+'/state',artifactDirectory:root+'/artifacts',releasePipelineDirectory:root+'/lanes'};
 const job={id:crypto.randomUUID(),action:'resource-release',resourceId:'testflight',sha:'a'.repeat(40),lease:'fixture-only'};
 const child=spawn(process.execPath,['-e',`const fs=require('fs');const input=JSON.parse(fs.readFileSync(0,'utf8'));const m=require(input.module);const w=m.beginResourceLifecycle(input.config,input.job);fs.mkdirSync(w.outputs,{mode:0o700});const updatedAt=Date.now();m.acknowledgeResourceCompletion(w,{success:false,completion:{job:{...input.job,state:'uncertain',updatedAt}}});m.finishResourceLifecycle(w);console.log(JSON.stringify({updatedAt}));setInterval(()=>{},1000);`],{stdio:['pipe','pipe','pipe']});
 const closed=once(child,'close');let stderr='';child.stderr.on('data',c=>stderr+=c);
 child.stdin.end(JSON.stringify({module:require.resolve('./pipeline-resource-lifecycle.cjs'),config,job}));
 let timeout;
 try{
  const message=await Promise.race([once(child.stdout,'data'),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Fixture startup timed out: '+stderr)),10000);})]);clearTimeout(timeout);
  const request={action:'reconcile',reconciliationTargetAction:'resource-release',resourceId:'testflight',deviceIds:[],targetJobId:job.id,sha:job.sha,expectedUpdatedAt:JSON.parse(message[0]).updatedAt};
  assert.equal(inspectStoppedResourcePreflight(config,request),false,'live owner remains protected');
  child.kill('SIGTERM');await closed;
  assert.equal(inspectStoppedResourcePreflight(config,request),true,'acknowledged stopped preflight is empty');
  fs.chmodSync(config.artifactDirectory+'/jobs',0o755);assert.equal(inspectStoppedResourcePreflight(config,request),false,'private ancestors remain required');fs.chmodSync(config.artifactDirectory+'/jobs',0o700);
  assert.equal(inspectStoppedResourcePreflight(config,{...request,expectedUpdatedAt:request.expectedUpdatedAt+1}),false,'completion revision must match');
  const workspace=config.artifactDirectory+'/jobs/'+job.id,file=workspace+'/resource-lifecycle.json',original=fs.readFileSync(file);
  const changed=edit=>{const v=JSON.parse(original);edit(v);fs.writeFileSync(file,JSON.stringify(v),{mode:0o600});assert.equal(inspectStoppedResourcePreflight(config,request),false);fs.writeFileSync(file,original);};
  changed(v=>{v.sourceRoot=root;});
  changed(v=>{v.owner.pid=process.pid;});
  changed(v=>{v.observedChildren=[{...v.owner,occurrenceId:crypto.randomUUID(),closed:true}];});
  changed(v=>{v.completionAcknowledged=false;v.completionProof=null;v.success=null;});
  changed(v=>{v.unknown=true;});
  fs.writeFileSync(workspace+'/outputs/upload-started.json','{}');assert.equal(inspectStoppedResourcePreflight(config,request),false);fs.unlinkSync(workspace+'/outputs/upload-started.json');
  fs.writeFileSync(workspace+'/unexpected','x');assert.equal(inspectStoppedResourcePreflight(config,request),false);fs.unlinkSync(workspace+'/unexpected');
  assert.equal(inspectStoppedResourcePreflight(config,request),true,'original proof remains readable after negative cases');
 }finally{clearTimeout(timeout);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');await closed;fs.rmSync(root,{recursive:true,force:true});}
});
