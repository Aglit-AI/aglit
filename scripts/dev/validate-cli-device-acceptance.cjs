'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),vm=require('node:vm'),{createRequire}=require('node:module');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-cli-device-acceptance-')));fs.chmodSync(root,0o700);
const helperFile=path.resolve(__dirname,'../deploy/cli-device-acceptance.cjs'),realRequire=createRequire(helperFile),box={module:{exports:{}},require:id=>id==='node:os'?{homedir:()=>root}:realRequire(id),process};
vm.runInNewContext(fs.readFileSync(helperFile,'utf8'),box,{filename:helperFile});const helper=box.module.exports;
const runId='11111111-1111-1111-1111-111111111111',attemptId='22222222-2222-2222-2222-222222222222',executionId='33333333-3333-3333-3333-333333333333',deviceId='44444444-4444-4444-4444-444444444444';
const {sourceRoot,sourceCommit:source}=require('./cli-acceptance-target-fixture.cjs').create(path.join(root,'source'),deviceId,'f'.repeat(64));
const candidate={sourceCommit:source,version:'1.0.99999',integrity:'sha512-YWJjZA==',sha256:'b'.repeat(64),candidate:true,tag:'cli-candidate',runtimePins:{'darwin-arm64':'5.0.99999-runtime.darwin-arm64','win32-x64':'5.0.99999-runtime.win32-x64'}};
const context={candidate,runId,attemptId,deviceId,executionId};
const report={kind:'aglit-cli-device-acceptance-v1',target:'iris',...context,cases:['install','runtime-status','tool-action','uninstall','reinstall'].map(id=>({id,status:'passed',evidence:['native-command://fixture/'+id]}))};
const result=value=>({message:JSON.stringify(value),truncated:false});
const node={key:'cli-device-journeys',acceptance:{target:'iris'},needs:['candidate']};
const previous={id:'55555555-5555-5555-5555-555555555555',kind:'command',status:'succeeded',closureConfirmed:true,exitCode:0};
const attempt={id:attemptId,kind:'remote',status:'succeeded',closureConfirmed:true,execution:{kind:'agent',authorizationId:'native-grant',configRevision:'e'.repeat(64),pipelineId:'cli',runId,nodeKey:node.key,sourceCommit:source,sourceAttemptId:attemptId,receiptId:executionId,platform:'win32',binding:{scopeKind:'owner-account',targetKeyFingerprint:'f'.repeat(64),authorizationId:'native-grant',targetDeviceId:deviceId,nodeKey:node.key}}};
const run={id:runId,pipelineId:'cli',configRevision:'e'.repeat(64),sourceCommit:source,packagePath:'packages/cli',buildDirectory:sourceRoot,nodes:[{key:'candidate',command:'deploy:candidate'},node,{key:'default',command:'deploy',needs:[node.key]}],commands:[{key:'candidate',status:'succeeded',attempts:[previous]},{key:node.key,status:'succeeded',attempts:[attempt]},{key:'default',status:'running',attempts:[{id:'66666666-6666-6666-6666-666666666666',kind:'command',status:'running',token:'77777777-7777-7777-7777-777777777777'}]}]};
const nativeReceipt={status:'succeeded',closureConfirmed:true,result:result(report)};
const readResult=a=>a.id===previous.id?result(candidate):result(report);
const state=path.join(root,'.aglit-ai/pipelines/device'),runFile=path.join(state,'runs/cli',runId+'.json');
function write(file,value){fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,JSON.stringify(value),{mode:0o600});}
const env={run:process.env.AGLIT_PIPELINE_RUN_ID,source:process.env.AGLIT_PIPELINE_SOURCE_COMMIT};
try{
 assert.deepEqual(JSON.parse(JSON.stringify(helper.resolve(run,node,attempt,nativeReceipt,readResult).context)),context);
 for(const mutate of [r=>r.candidate.version='1.0.1',r=>r.candidate.runtimePins['win32-x64']='5.0.1',r=>r.deviceId='wrong',r=>r.executionId=runId,r=>r.runId=attemptId,r=>r.cases.pop(),r=>r.cases[1].id='install',r=>r.cases[0].status='blocked',r=>r.cases[0].evidence=[],r=>r.unexpected=true]){const value=structuredClone(report);mutate(value);assert.throws(()=>helper.admitReport(value,context));}
 for(const mutate of [a=>a.kind='agent',a=>a.execution.sourceCommit='c'.repeat(40),a=>a.execution.sourceAttemptId=runId,a=>a.execution.binding.nodeKey='other',a=>a.execution.platform='darwin']){const value=structuredClone(attempt);mutate(value);assert.throws(()=>helper.resolve(run,node,value,nativeReceipt,readResult));}
 assert.throws(()=>helper.resolve(run,node,attempt,{...nativeReceipt,closureConfirmed:false},readResult));
 write(runFile,run);for(const a of [previous,attempt])write(path.join(state,'commands/cli',runId,a.id,'result.json'),readResult(a));
 const promotion=run.commands[2].attempts[0];write(path.join(state,'commands/cli',runId,promotion.id,'launch.json'),{token:promotion.token,runId,sourceCommit:source,configRevision:run.configRevision,script:'deploy',buildDirectory:sourceRoot,cwd:path.join(sourceRoot,'packages/cli')});
 process.env.AGLIT_PIPELINE_RUN_ID=runId;process.env.AGLIT_PIPELINE_SOURCE_COMMIT=source;
 const options={sourceRoot,source,version:candidate.version,integrity:candidate.integrity,runtimePins:candidate.runtimePins};
 for(const change of [{id:attemptId},{pipelineId:'other'},{sourceCommit:'f'.repeat(40)},{buildDirectory:path.join(root,'other-source')},{imported:true}]){write(runFile,{...run,...change});assert.throws(()=>helper.admit(options));}write(runFile,run);
 const held=helper.admit(options);held.verify();
 // Normal later-stage progress does not invalidate the closed candidate/native proof.
 const progress=structuredClone(run);progress.commands[2].progress='publishing';write(runFile,progress);held.verify();
 for(const mutate of [r=>r.commands[2].status='failed',r=>r.commands[2].status='cancelled',r=>r.commands[2].attempts[0].status='failed',r=>r.commands[2].attempts[0].id=executionId,r=>r.commands[2].attempts[0].token='replacement',r=>r.commands[2].key='other']){const value=structuredClone(progress);mutate(value);write(runFile,value);assert.throws(()=>held.verify());}write(runFile,progress);
 const changed=structuredClone(progress);changed.commands[1].status='failed';write(runFile,changed);assert.throws(()=>held.verify());write(runFile,run);held.close();assert.throws(()=>held.verify());
 for(const change of [{source:'d'.repeat(40)},{version:'1.0.1'},{integrity:'sha512-Zg=='},{runtimePins:{'darwin-arm64':'5.0.1','win32-x64':'5.0.1'}}])assert.throws(()=>helper.admit({...options,...change}));
 const heldBytes=helper.admit(options),proof=path.join(state,'commands/cli',runId,attempt.id,'result.json');write(proof,result({...report,cases:[]}));assert.throws(()=>heldBytes.verify());heldBytes.close();
 const serviceFile=path.resolve(__dirname,'../../packages/pipeline-app/src/device-pipeline-service.cjs'),service=fs.readFileSync(serviceFile,'utf8');
 const admissionBody=service.slice(service.indexOf('  function admitWorkflowAcceptance('),service.indexOf('  async function reconcile(run) {'));
 const actualBackend={require:createRequire(serviceFile),admitAgentAcceptance:require('../../packages/pipeline-app/src/pipeline-agent-acceptance.cjs').admitAgentAcceptance,path,attemptDirectory:(_run,a)=>path.join(state,'commands/cli',runId,a.id),read:file=>JSON.parse(fs.readFileSync(file))};
 vm.runInNewContext(admissionBody+';this.admitWorkflowAcceptance=admitWorkflowAcceptance;',actualBackend);
 write(proof,result(report));const qa=run.commands[1];assert.equal(actualBackend.admitWorkflowAcceptance(run,qa,attempt,nativeReceipt).status,'succeeded');
 const local={...attempt,kind:'agent'};assert.equal(actualBackend.admitWorkflowAcceptance(run,qa,local,nativeReceipt).status,'waiting');assert.match(qa.waitReason,/Blocked: original Iris/);
 assert.equal(actualBackend.admitWorkflowAcceptance(run,qa,attempt,nativeReceipt).status,'succeeded');assert.equal(qa.waitReason,undefined);
 const {compilePipelineConfig}=require('../../packages/pipeline-app/scripts/package-pipeline-definition.cjs');
 const plan=compilePipelineConfig(require('yaml').parse(fs.readFileSync(path.resolve(__dirname,'../../packages/cli/.aglit/pipelines.yaml'),'utf8')));
 assert.deepEqual(plan.nodes.find(n=>n.key==='default').needs,[node.key]);assert.equal(plan.nodes.find(n=>n.key===node.key).platform,'win32');assert.equal(plan.nodes.find(n=>n.key==='candidate').command,'deploy:candidate');
 const {admitAgentAcceptance}=require('../../packages/pipeline-app/src/pipeline-agent-acceptance.cjs');
 assert.equal(admitAgentAcceptance({target:'iris'},nativeReceipt,source).status,'waiting');assert.equal(admitAgentAcceptance({target:'iris'},nativeReceipt,source,context).status,'succeeded');
 console.log('PASS: actual backend resolver with native-reference fixtures, exact candidate/runtime/device/run binding, five real-evidence cases, withheld promotion, closed/changed proof rejection; no live device action or publication');
}finally{for(const [key,value]of [['AGLIT_PIPELINE_RUN_ID',env.run],['AGLIT_PIPELINE_SOURCE_COMMIT',env.source]])if(value===undefined)delete process.env[key];else process.env[key]=value;fs.rmSync(root,{recursive:true,force:true});}
