'use strict';
// Exercise the retained package runner with a real, tiny package command. This
// fixture is not a native build, release receipt, or publication qualification.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {execFileSync,spawnSync}=require('node:child_process');
async function validatePublicApi(root,pnpmVersion){
 const source=path.join(root,'public-api-source'),origin=path.join(root,'public-api-origin.git'),stateDirectory=path.join(root,'public-api-state');
 fs.mkdirSync(source);fs.mkdirSync(stateDirectory);
 const git=(args,cwd=source)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git(['init','--bare',origin],root);git(['init','-b','master']);git(['config','user.name','Pipeline fixture']);git(['config','user.email','fixture@example.test']);git(['remote','add','origin',origin]);
 fs.writeFileSync(path.join(source,'package.json'),JSON.stringify({private:true,packageManager:'pnpm@'+pnpmVersion}));
 fs.writeFileSync(path.join(source,'.gitignore'),'node_modules/\npnpm-lock.yaml\n');
 const pkg=path.join(source,'packages/public-api');fs.mkdirSync(path.join(pkg,'.aglit'),{recursive:true});
 fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'@aglit-ai/public-api',version:'1.0.0',scripts:{build:'node build.cjs',deploy:'node publish.cjs'}}));
 const verifier=path.resolve(__dirname,'../deploy/verify-public-api-release-source.cjs');
 fs.writeFileSync(path.join(pkg,'build.cjs'),`const fs=require('fs'),path=require('path'),{execFileSync}=require('child_process');(async()=>{const state=process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY,source=path.resolve('../..'),next=fs.readFileSync(path.join(state,'next-source'),'utf8');execFileSync('git',['push','origin',next+':refs/heads/master'],{cwd:source,stdio:'pipe'});const verified=await require(${JSON.stringify(verifier)}).verifyReleaseSource(source);fs.writeFileSync(path.join(state,'build-proof.json'),JSON.stringify({pid:process.pid,verified,source:process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT,nativeAdmission:process.env.AGLIT_PACKAGE_CD_SOURCE_ADMISSION??null,completed:true}));})().catch(e=>{console.error(e);process.exitCode=1});\n`);
 fs.writeFileSync(path.join(pkg,'publish.cjs'),"require('fs').writeFileSync(require('path').join(process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY,'published'),'unexpected');\n");
 fs.writeFileSync(path.join(pkg,'.aglit/pipelines.yaml'),`version: 1\nname: PublicAPI fixture\ncache:\n  directory: ${JSON.stringify(path.join(root,'public-api-cache'))}\nstages:\n  - id: build\n    command: build\n  - id: default\n    command: deploy\n`);
 git(['add','.']);git(['commit','-m','PublicAPI committed full plan']);git(['push','origin','master']);
 const sha=git(['rev-parse','HEAD']),next=git(['commit-tree','HEAD^{tree}','-p',sha,'-m','Concurrent integrated source']);
 fs.writeFileSync(path.join(stateDirectory,'next-source'),next);
 const configFile=path.join(root,'public-api-config.json'),config={branch:'master',stateDirectory,intervalSeconds:60,targets:[{id:'public-api-fixture',directory:source,package:'packages/public-api',stages:['default']}]};
 fs.writeFileSync(configFile,JSON.stringify(config));
 const invoke=(file=configFile,extra=[],env=process.env)=>spawnSync(process.execPath,[path.resolve(__dirname,'../deploy/package-cd-build-only.cjs'),'--config',file,'--target','public-api-fixture','--source',sha,...extra],{env,encoding:'utf8',timeout:20000,maxBuffer:1024*1024});
 const first=invoke();assert.equal(first.status,0,first.stderr||first.stdout);
 const summary=JSON.parse(first.stdout.trim().split('\n').at(-1)),stateFile=path.join(stateDirectory,'public-api-fixture.json'),state=JSON.parse(fs.readFileSync(stateFile)),proof=JSON.parse(fs.readFileSync(path.join(stateDirectory,'build-proof.json')));
 assert.equal(summary.status,'succeeded');assert.equal(summary.reused,false);assert.equal(proof.completed,true);assert.equal(proof.source,sha);assert.equal(proof.verified,sha);assert.equal(proof.nativeAdmission,null);assert.equal(state.sourceAdmission,undefined);
 assert.equal(git(['ls-remote','origin','refs/heads/master']).split(/\s/)[0],next);assert.equal(git(['rev-parse','HEAD']),sha);
 assert.deepEqual(state.execution.steps.map(s=>s.id),['build','default']);assert.deepEqual(state.completedStages,[]);assert.equal(state.phase,'ready');assert.equal(state.execution.attempts.length,1);assert.equal(state.execution.attempts[0].exitCode,0);assert.equal(state.execution.attempts[0].status,'succeeded');assert.equal(fs.existsSync(path.join(stateDirectory,'published')),false);
 assert.throws(()=>process.kill(proof.pid,0),e=>e.code==='ESRCH');
 const manualEnv={...process.env};delete manualEnv.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
 await assert.rejects(()=>require(verifier).verifyReleaseSource(source,manualEnv),/manual releases require exact current origin\/master/);
 const reused=invoke();assert.equal(reused.status,0,reused.stderr);assert.equal(JSON.parse(reused.stdout.trim().split('\n').at(-1)).reused,true);assert.equal(JSON.parse(fs.readFileSync(stateFile)).execution.attempts.length,1);
 assert.notEqual(invoke(configFile,['--unknown','bad']).status,0);
 const unsupportedConfig=path.join(root,'unsupported-package.json');fs.writeFileSync(unsupportedConfig,JSON.stringify({...config,targets:[{...config.targets[0],package:'packages/crypto'}]}));
 assert.notEqual(invoke(unsupportedConfig).status,0);assert.equal(JSON.parse(fs.readFileSync(stateFile)).execution.attempts.length,1);
 const deferredConfig=path.join(root,'public-api-deferred.json'),capacity=path.join(root,'public-api-capacity.json');
 fs.writeFileSync(deferredConfig,JSON.stringify({...config,stateDirectory:path.join(root,'public-api-deferred-state')}));fs.writeFileSync(capacity,JSON.stringify({minimumBuildFreeBytes:Number.MAX_SAFE_INTEGER}));
 const deferred=invoke(deferredConfig,[],{...process.env,AGLIT_PIPELINE_RUNNER_CONFIG:capacity});assert.equal(deferred.status,75,deferred.stderr);assert.equal(JSON.parse(deferred.stdout.trim().split('\n').at(-1)).commandStarted,false);
 const waiting=JSON.parse(fs.readFileSync(path.join(root,'public-api-deferred-state/public-api-fixture.json')));assert.equal(waiting.execution,undefined);
 console.log(JSON.stringify({publicApiRealBuild:true,remoteAdvancedDuringBuild:true,canonicalFrozenSourceVerified:true,manualStaleSourceRejected:true,nativeAdmissionNotFabricated:true,publishCommands:0,completedBuildReused:true,capacityDeferredWithoutCommand:true}));
}
async function main(){
 const runner=fs.readFileSync(path.resolve(__dirname,'../../packages/pipeline-app/scripts/package-cd.cjs'),'utf8'),scope={process};
 require('node:vm').runInNewContext(runner.slice(runner.indexOf('function stageScript('),runner.indexOf('function applyPackagePipeline('))+';this.stageScript=stageScript;',scope);
 assert.throws(()=>scope.stageScript('canary-journeys',{pipelinePlan:{steps:[{id:'canary-journeys',agent:'Verify the original fixture'}]}}),/Agent workflow requires the device task runtime/);
 const parent=path.join(os.homedir(),'.aglit-ai/pipelines/validation');fs.mkdirSync(parent,{recursive:true,mode:0o700});
 const root=fs.mkdtempSync(path.join(parent,'package-cd-build-only-')),source=path.join(root,'source'),stateDirectory=path.join(root,'state'),origin=path.join(root,'origin.git');
 fs.mkdirSync(source,{mode:0o700});fs.mkdirSync(stateDirectory,{mode:0o700});
 const git=(args,cwd=source)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 try{
  git(['init','--bare',origin],root);git(['init','-b','master']);git(['config','user.name','Pipeline fixture']);git(['config','user.email','fixture@example.test']);git(['remote','add','origin',origin]);
  const packageRoot=path.join(source,'packages/desktop-app');fs.mkdirSync(path.join(packageRoot,'.aglit'),{recursive:true});
  const pnpmVersion=execFileSync('pnpm',['--version'],{cwd:root,encoding:'utf8',timeout:10000}).trim();assert.match(pnpmVersion,/^\d+\.\d+\.\d+$/);
  fs.writeFileSync(path.join(source,'package.json'),JSON.stringify({name:'pipeline-build-only-fixture',private:true,packageManager:'pnpm@'+pnpmVersion}));
  fs.writeFileSync(path.join(source,'.gitignore'),'node_modules/\npnpm-lock.yaml\n');
  fs.writeFileSync(path.join(packageRoot,'package.json'),JSON.stringify({name:'@aglit-ai/desktop-app',version:'1.0.0',scripts:{build:'node build.cjs','deploy:canary':'node canary.cjs'}}));
  fs.writeFileSync(path.join(packageRoot,'build.cjs'),`const fs=require('fs'),path=require('path');const state=process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY;const admission=require(${JSON.stringify(path.resolve(__dirname,'../deploy/package-source-policy.cjs'))}).buildAdmission(${JSON.stringify(source)},'desktop-app',process.platform==='darwin'?'mac':'win');if(!admission)throw Error('Real source admission missing');setTimeout(()=>fs.writeFileSync(path.join(state,'build-proof.json'),JSON.stringify({pid:process.pid,completed:true,source:process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT,admissionId:admission.admission.id})),80);\n`);
  fs.writeFileSync(path.join(packageRoot,'canary.cjs'),"require('fs').writeFileSync(require('path').join(process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY,'canary-dispatched'),'unexpected');\n");
  fs.writeFileSync(path.join(packageRoot,'.aglit/pipelines.yaml'),`version: 1\nname: Build-only fixture\ncache:\n  directory: ${JSON.stringify(path.join(root,'cache'))}\nstages:\n  - parallel:\n      mac:\n        - id: build\n          command: build\n        - id: canary\n          command: deploy:canary\n          workflows:\n            - id: canary-journeys\n              agent: Verify the original admitted fixture without creating another identity.\n      windows:\n        - id: build\n          command: build\n`);
  const platform=process.platform==='darwin'?'mac':process.platform==='win32'?'windows':null;if(!platform)throw Error('Native package source-admission fixture requires Mac or Windows');
  fs.writeFileSync(path.join(packageRoot,'.aglit',platform+'-publication-source-policy.json'),JSON.stringify({version:1,policy:'finish-admitted'}));
  git(['add','.']);git(['commit','-m','Fixture committed pipeline']);git(['push','origin','master']);
  const sha=git(['rev-parse','HEAD']),configFile=path.join(root,'config.json');
  fs.writeFileSync(configFile,JSON.stringify({branch:'master',stateDirectory,intervalSeconds:60,targets:[{id:'fixture-mac',directory:source,package:'packages/desktop-app',platform:process.platform,pipelineBranch:'mac',stages:['canary','canary-journeys']}]}));
  const invoke=(file=configFile,environment=process.env)=>{
   const result=spawnSync(process.execPath,[path.resolve(__dirname,'../deploy/package-cd-build-only.cjs'),'--config',file,'--target','fixture-mac','--source',sha],{env:environment,encoding:'utf8',timeout:20000,maxBuffer:1024*1024});
   if(result.error)throw result.error;
   const lines=result.stdout.trim().split('\n');let summary;try{summary=JSON.parse(lines.at(-1));}catch{throw Error(result.stderr||result.stdout);}
   return {code:result.status,summary};
  };
  const first=invoke();assert.equal(first.code,0);assert.equal(first.summary.status,'succeeded');assert.equal(first.summary.reused,false);
  const state=JSON.parse(fs.readFileSync(path.join(stateDirectory,'fixture-mac.json'))),proof=JSON.parse(fs.readFileSync(path.join(stateDirectory,'build-proof.json')));
  assert.equal(proof.completed,true);assert.equal(proof.source,sha);assert.equal(state.phase,'ready');assert.equal(state.sha,sha);
  assert.equal(state.execution.attempts.length,1);assert.equal(state.execution.attempts[0].stepId,'build');assert.equal(state.execution.attempts[0].status,'succeeded');assert.equal(state.execution.attempts[0].exitCode,0);
  assert.deepEqual(state.execution.steps.map(step=>step.id),['build','canary','canary-journeys']);assert.equal(state.execution.steps[2].agent,'Verify the original admitted fixture without creating another identity.');
  assert.equal(fs.existsSync(path.join(stateDirectory,'canary-dispatched')),false);assert.deepEqual(state.completedStages,[]);
  const admission=JSON.parse(fs.readFileSync(state.sourceAdmission.file));assert.equal(admission.id,proof.admissionId);assert.equal(admission.buildAttemptId,state.execution.attempts[0].id);assert.equal(admission.runId,state.execution.run.id);
  assert.equal(first.summary.buildAttemptId,state.execution.attempts[0].id);assert.equal(first.summary.sourceAdmission.sha256,state.sourceAdmission.sha256);
  assert.throws(()=>process.kill(proof.pid,0),error=>error.code==='ESRCH');
  const reused=invoke();assert.equal(reused.code,0);assert.equal(reused.summary.reused,true);assert.equal(reused.summary.buildAttemptId,first.summary.buildAttemptId);
  assert.equal(JSON.parse(fs.readFileSync(path.join(stateDirectory,'fixture-mac.json'))).execution.attempts.length,1);
  const deferredDirectory=path.join(root,'deferred-state'),deferredConfig=path.join(root,'deferred-config.json'),capacityConfig=path.join(root,'capacity.json');
  const config=JSON.parse(fs.readFileSync(configFile));config.stateDirectory=deferredDirectory;fs.writeFileSync(deferredConfig,JSON.stringify(config));
  fs.writeFileSync(capacityConfig,JSON.stringify({minimumBuildFreeBytes:Number.MAX_SAFE_INTEGER}),{mode:0o600});
  const deferred=invoke(deferredConfig,{...process.env,AGLIT_PIPELINE_RUNNER_CONFIG:capacityConfig});
  assert.equal(deferred.code,75);assert.equal(deferred.summary.status,'deferred');assert.equal(deferred.summary.commandStarted,false);
  const waiting=JSON.parse(fs.readFileSync(path.join(deferredDirectory,'fixture-mac.json')));assert.equal(waiting.phase,'waiting');assert.equal(waiting.execution,undefined);assert.equal(fs.existsSync(path.join(deferredDirectory,'build-proof.json')),false);
  await validatePublicApi(root,pnpmVersion);
  console.log(JSON.stringify({realBuildCompleted:true,recordedBuildSucceeded:true,sourceAdmissionBound:true,fullCommittedPlanPreserved:true,canaryCommandsDispatched:0,agentCommandsDispatched:0,agentExecutionStillRefused:true,childExitConfirmed:true,completedBuildReusedWithoutReplay:true,capacityDeferredWithoutCommand:true}));
 }finally{fs.rmSync(root,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;});
