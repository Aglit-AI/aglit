'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {admitAgentAcceptance,candidateForWorkflow}=require('./pipeline-agent-acceptance.cjs');
const {compilePipelineConfig}=require('./pipeline-config.cjs');
const source='a'.repeat(40),policy={target:'miki',feature:'cold-launch',candidate:'canary'};
const candidate=()=>({kind:'aglit-release-candidate-v1',sourceCommit:source,packagePath:'packages/desktop-app',platform:'mac',version:'5.0.1',build:'12',artifactSha256:'b'.repeat(64),channel:'canary'});
const report=()=>({kind:'aglit-canary-acceptance-v2',sourceCommit:source,target:'miki',candidate:candidate(),expectedVersion:'5.0.1',installedVersion:'5.0.1',installedBuild:'12',cases:[{id:'cold-launch',status:'passed',evidence:['https://example.invalid/test-fixture/cold-launch']}]});
const receipt=value=>({status:'succeeded',closureConfirmed:true,task:{status:'succeeded'},result:{message:JSON.stringify(value),truncated:false}});
const admit=value=>admitAgentAcceptance(policy,value,source,{candidate:candidate()});
test('only complete source, artifact, feature and installed-version acceptance passes',()=>{
 const passed=receipt(report());assert.equal(admit(passed),passed);
 for(const mutate of [
  r=>r.sourceCommit='c'.repeat(40),r=>r.target='joe',r=>r.installedVersion='old',r=>r.installedBuild='11',
  r=>r.candidate.artifactSha256='d'.repeat(64),r=>r.candidate.sourceCommit='e'.repeat(40),
  r=>r.candidate.channel='internal',r=>r.candidate.extra=true,r=>r.expectedVersion='old',
  r=>r.cases.pop(),r=>r.cases.push({...r.cases[0]}),r=>r.cases[0].id='version',
  r=>r.cases[0].status='failed',r=>r.cases[0].status='blocked',r=>r.cases[0].status='not-verified',
  r=>r.cases[0].evidence=[],r=>r.cases[0].unexpected=true,r=>r.unexpected=true,
  r=>r.kind='aglit-canary-acceptance-v1'
 ]){
  const value=report();mutate(value);const result=admit(receipt(value));assert.equal(result.status,'failed');assert.equal(result.task.status,'succeeded');assert.equal(result.closureConfirmed,true);
 }
 assert.equal(admitAgentAcceptance(policy,passed,source).status,'failed','A report cannot manufacture its own native predecessor');
 for(const result of [undefined,{message:'Tests were blocked',truncated:false},{message:JSON.stringify(report()),truncated:true}])
  assert.equal(admit({status:'succeeded',closureConfirmed:true,result}).status,'failed');
});
test('existing workflows and uncertain live tasks keep their original outcome',()=>{
 const value=receipt(report());assert.equal(admitAgentAcceptance(undefined,value,source),value);
 for(const status of ['running','waiting','failed','interrupted']){const current={...value,status};assert.equal(admit(current),current);}
 const uncertain={...value,closureConfirmed:false};assert.equal(admit(uncertain),uncertain);
});
test('frozen plan requires the actual earlier native candidate before acceptance and production',()=>{
 const config={version:1,name:'Fixture',cache:{directory:'~/.aglit-ai/pipelines/fixture'},stages:[{id:'canary',command:'deploy:canary',workflows:[{id:'qa',agent:'Exercise actual app',acceptance:policy}]},{id:'production',command:'deploy'}]};
 const plan=compilePipelineConfig(config);assert.deepEqual(plan.nodes.find(n=>n.key==='qa').acceptance,policy);assert.deepEqual(plan.nodes.find(n=>n.key==='production').needs,['qa']);
 for(const replacement of [{target:'other'},{target:'miki',extra:true},{},{target:'miki'},{...policy,candidate:'missing'},{...policy,feature:'unknown'}]){
  const value=structuredClone(config);value.stages[0].workflows[0].acceptance=replacement;assert.throws(()=>compilePipelineConfig(value));
 }
 const value=structuredClone(config);value.stages[0].workflows[0]={id:'qa',command:'verify',acceptance:policy};assert.throws(()=>compilePipelineConfig(value));
});
test('real local and remote reconciliation requires the native candidate and rejects a regression',async()=>{
 const sourceText=fs.readFileSync(path.join(__dirname,'device-pipeline-service.cjs'),'utf8');
 const body=sourceText.slice(sourceText.indexOf('  function admitWorkflowAcceptance(run,command,attempt,receipt){'),sourceText.indexOf('  async function launch(run,node,command) {'));
 assert.ok(body.includes('candidateForWorkflow'));
 for(const kind of ['agent','remote'])for(const condition of ['passed','regression','missing-candidate','artifact-substitution']){
  const value=report();if(condition==='regression')value.cases[0].status='failed';if(condition==='artifact-substitution')value.candidate.artifactSha256='f'.repeat(64);
  const original=receipt(value),attempt={id:'qa-attempt',kind,status:'running',task:{id:'owned-task'},execution:{id:'owned-execution'}},command={key:'qa',status:'running',attempts:[attempt]};
  const nativeAttempt={id:'native-attempt',kind:'command',status:'succeeded',closureConfirmed:true,exitCode:0};
  const run={sourceCommit:source,packagePath:'packages/desktop-app',nodes:[{key:'canary',branch:'',command:'deploy:canary',needs:[]},{key:'qa',branch:'',needs:['canary'],acceptance:policy}],commands:[{key:'canary',status:'succeeded',attempts:[nativeAttempt]},command]};
  const context={admitAgentAcceptance,candidateForWorkflow,options:{agentAdapter:{poll:async()=>original},executionAdapter:{poll:async()=>original}},clone:structuredClone,retainResult(){},path,attemptDirectory:(_run,a)=>'/fixture/'+a.id,
   read:(file,fallback)=>file==='/fixture/native-attempt/result.json'&&condition!=='missing-candidate'?{message:JSON.stringify(candidate()),truncated:false}:fallback,
   atomic(){},now:()=>new Date().toISOString(),terminal:new Set(['succeeded','failed','interrupted'])};
  vm.runInNewContext(body+';this.reconcile=reconcile;',context);
  await context.reconcile(run);
  assert.equal(command.status,condition==='passed'?'succeeded':'failed',kind+': '+condition);
  assert.equal(attempt.closureConfirmed,true);assert.equal(original.task.status,'succeeded');
  if(condition==='regression')assert.match(attempt.error,/cold-launch/);
 }
});
