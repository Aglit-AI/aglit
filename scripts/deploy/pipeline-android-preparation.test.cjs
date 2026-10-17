'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process'),{once}=require('node:events');
const {inspect}=require('./pipeline-resource-recovery.cjs');
test('Android recovery admits only a stopped original occurrence with frozen source and no artifact',{skip:process.platform!=='darwin'},async()=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'android-preparation-'))),repo=root+'/repo';fs.mkdirSync(repo);fs.mkdirSync(repo+'/packages/mobile-app',{recursive:true});
 const app={expo:{version:'1.0.277',android:{package:'ai.aglit.mobile',versionCode:69}}};fs.writeFileSync(repo+'/packages/mobile-app/app.json',JSON.stringify(app));fs.writeFileSync(repo+'/packages/mobile-app/package.json',JSON.stringify({version:app.expo.version}));
 const git=args=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();git(['init','-q']);git(['add','.']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Frozen Android fixture']);
 const sha=git(['rev-parse','HEAD']),tree=git(['rev-parse','HEAD^{tree}']);
 const config={repo,stateDirectory:root+'/state',artifactDirectory:root+'/artifacts',releasePipelineDirectory:root+'/lanes'},lane=root+'/lanes/mobile/android/darwin-arm64-node26',source=lane+'/sources/'+sha+'/source';fs.mkdirSync(path.dirname(source),{recursive:true,mode:0o700});execFileSync('git',['clone','-q','--shared',repo,source]);fs.writeFileSync(path.dirname(source)+'/source-owner.json',JSON.stringify({version:1,repository:repo,commonDirectory:repo+'/.git'}),{mode:0o600});
 const job={id:crypto.randomUUID(),action:'resource-release',resourceId:'google-play',sha,lease:'fixture-only'};
 const child=spawn(process.execPath,['-e',`const fs=require('fs'),i=JSON.parse(fs.readFileSync(0,'utf8')),m=require(i.module),w=m.beginResourceLifecycle(i.config,i.job);fs.mkdirSync(w.outputs,{mode:0o700});m.recordResourceLane(w,{lane:i.lane,source:i.source});fs.writeFileSync(w.root+'/source-provenance.json',JSON.stringify({version:1,jobId:i.job.id,sourceCommit:i.job.sha,sourceRoot:i.source,sourceTree:i.tree}),{mode:0o600});m.markResourcePublicationPending(w);const updatedAt=Date.now();m.acknowledgeResourceCompletion(w,{success:false,completion:{job:{...i.job,state:'uncertain',updatedAt}}});m.finishResourceLifecycle(w);console.log(JSON.stringify({updatedAt}));setInterval(()=>{},1000);`],{stdio:['pipe','pipe','pipe']});const closed=once(child,'close');let timeout,other;
 child.stdin.end(JSON.stringify({module:require.resolve('./pipeline-resource-lifecycle.cjs'),config,job,lane,source,tree}));
 try{
  const [message]=await Promise.race([once(child.stdout,'data'),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('Fixture timed out')),10000);})]);clearTimeout(timeout);
  const request={action:'reconcile',reconciliationTargetAction:'resource-release',resourceId:'google-play',deviceIds:[],targetJobId:job.id,sha,expectedUpdatedAt:JSON.parse(message).updatedAt};
  assert.equal(inspect(config,request).resource.preparationState,'unknown','live owner');child.kill('SIGTERM');await closed;
  const verified=()=>{const value=inspect(config,request);assert.equal(value.runnerState,'idle');assert.equal(value.resource.preparationState,'source-only');assert.equal(value.resource.publicationState,'unknown');};verified();
  const workspace=config.artifactDirectory+'/jobs/'+job.id;
  fs.writeFileSync(workspace+'/outputs/upload-started.json','{}');assert.equal(inspect(config,request).resource.preparationState,'unknown','all retained artifacts protected');fs.unlinkSync(workspace+'/outputs/upload-started.json');
  const provenance=workspace+'/source-provenance.json',original=fs.readFileSync(provenance);const p=JSON.parse(original);p.sourceTree='0'.repeat(40);fs.writeFileSync(provenance,JSON.stringify(p));assert.equal(inspect(config,request).resource.preparationState,'unknown','tree mismatch');fs.writeFileSync(provenance,original);
  fs.writeFileSync(source+'/packages/mobile-app/app.json','{}');assert.equal(inspect(config,request).resource.preparationState,'unknown','authored changes');fs.writeFileSync(source+'/packages/mobile-app/app.json',JSON.stringify(app));
  other=spawn('/bin/sleep',['5'],{cwd:source});const otherClosed=once(other,'close');await once(other,'spawn');assert.equal(inspect(config,request).resource.preparationState,'unknown','detached source user');other.kill('SIGTERM');await otherClosed;other=null;
  verified();
 }finally{clearTimeout(timeout);if(other)other.kill('SIGTERM');if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');await closed;fs.rmSync(root,{recursive:true,force:true});}
});
