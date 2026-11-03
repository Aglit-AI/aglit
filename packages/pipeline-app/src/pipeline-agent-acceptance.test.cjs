'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {admitAgentAcceptance}=require('./pipeline-agent-acceptance.cjs');
const {compilePipelineConfig}=require('./pipeline-config.cjs');
const schema=require('./pipeline-agent-acceptance.schema.json');
const source='a'.repeat(40),policy={target:'miki'};
const report=()=>({kind:'aglit-canary-acceptance-v1',sourceCommit:source,target:'miki',expectedVersion:'5.0.1 (12)',installedVersion:'5.0.1 (12)',cases:schema.properties.cases.items.properties.id.enum.map(id=>({id,status:'passed',evidence:['https://example.invalid/test-fixture/'+id]}))});
const receipt=value=>({status:'succeeded',closureConfirmed:true,task:{status:'succeeded'},result:{message:JSON.stringify(value),truncated:false}});
test('only complete source-bound installed-version acceptance passes',()=>{
 const passed=receipt(report());assert.equal(admitAgentAcceptance(policy,passed,source),passed);
 for(const mutate of [r=>r.sourceCommit='b'.repeat(40),r=>r.target='joe',r=>r.installedVersion='old',r=>r.cases.pop(),r=>r.cases[1].id='version',r=>r.cases[0].status='failed',r=>r.cases[0].status='blocked',r=>r.cases[0].status='not-verified',r=>r.cases[0].evidence=[],r=>r.cases[0].unexpected=true,r=>r.unexpected=true]){
  const value=report();mutate(value);const result=admitAgentAcceptance(policy,receipt(value),source);assert.equal(result.status,'failed');assert.equal(result.task.status,'succeeded');assert.equal(result.closureConfirmed,true);
 }
 for(const result of [undefined,{message:'Tests were blocked',truncated:false},{message:JSON.stringify(report()),truncated:true}])assert.equal(admitAgentAcceptance(policy,{status:'succeeded',closureConfirmed:true,result},source).status,'failed');
});
test('existing workflows and uncertain live tasks keep their original outcome',()=>{
 const value=receipt(report());assert.equal(admitAgentAcceptance(undefined,value,source),value);
 for(const status of ['running','waiting','failed','interrupted']){const current={...value,status};assert.equal(admitAgentAcceptance(policy,current,source),current);}
 const uncertain={...value,closureConfirmed:false};assert.equal(admitAgentAcceptance(policy,uncertain,source),uncertain);
});
test('frozen plan puts acceptance before production and rejects command/unknown policy inputs',()=>{
 const config={version:1,name:'Fixture',cache:{directory:'~/.aglit-ai/pipelines/fixture'},stages:[{id:'canary',command:'deploy:canary',workflows:[{id:'qa',agent:'Exercise actual app',acceptance:policy}]},{id:'production',command:'deploy'}]};
 const plan=compilePipelineConfig(config);assert.deepEqual(plan.nodes.find(n=>n.key==='qa').acceptance,policy);assert.deepEqual(plan.nodes.find(n=>n.key==='production').needs,['qa']);
 for(const replacement of [{target:'other'},{target:'miki',extra:true},{}]){const value=structuredClone(config);value.stages[0].workflows[0].acceptance=replacement;assert.throws(()=>compilePipelineConfig(value));}
 const value=structuredClone(config);value.stages[0].workflows[0]={id:'qa',command:'verify',acceptance:policy};assert.throws(()=>compilePipelineConfig(value));
});
test('real local and remote reconciliation fail a completed task that reports a regression',async()=>{
 const sourceText=fs.readFileSync(path.join(__dirname,'device-pipeline-service.cjs'),'utf8');
 const body=sourceText.slice(sourceText.indexOf('  function admitWorkflowAcceptance(run,command,attempt,receipt){'),sourceText.indexOf('  async function launch(run,node,command) {'));
 assert.ok(body.includes('admitAgentAcceptance'));
 for(const kind of ['agent','remote'])for(const regression of [false,true]){
  const value=report();if(regression)value.cases.find(c=>c.id==='cold-launch').status='failed';
  const original=receipt(value),attempt={kind,status:'running',task:{id:'owned-task'},execution:{id:'owned-execution'}},command={key:'qa',status:'running',attempts:[attempt]};
  const context={admitAgentAcceptance,options:{agentAdapter:{poll:async()=>original},executionAdapter:{poll:async()=>original}},clone:structuredClone,retainResult(){},path,attemptDirectory:()=>'/fixture',read:(_file,fallback)=>fallback,atomic(){},now:()=>new Date().toISOString(),terminal:new Set(['succeeded','failed','interrupted'])};
  vm.runInNewContext(body+';this.reconcile=reconcile;',context);
  await context.reconcile({sourceCommit:source,nodes:[{key:'qa',acceptance:policy}],commands:[command]});
  assert.equal(command.status,regression?'failed':'succeeded');assert.equal(attempt.closureConfirmed,true);assert.equal(original.task.status,'succeeded');if(regression)assert.match(attempt.error,/cold-launch/);
 }
});
