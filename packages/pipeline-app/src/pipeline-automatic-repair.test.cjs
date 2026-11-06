'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const {stepRepair,repairable,isRepairActive,parseRepairResult}=require('./pipeline-automatic-repair.cjs');
const {compilePipelineConfig}=require('./pipeline-config.cjs');
const resourceRepair=require('./device-pipeline-resource-repair.cjs');
const context={pipelineId:'pipeline',runId:'run',commandId:'windows/build',sourceCommit:'a'.repeat(40),configRevision:'b'.repeat(64),node:{employeeId:'original-worker'},cwd:'/owned/source',cacheDirectory:'/owned/cache',buildDirectory:'/owned/source',attemptId:'attempt',reason:'Missing local tool',readOnly:false};
const report=(fields={})=>({kind:'aglit-pipeline-repair-v1',sourceCommit:context.sourceCommit,commandId:context.commandId,outcome:'repaired',retrySafe:true,summary:'Verified the original tool on this device',evidence:['test://original-tool-result'],...fields});
function fixture(){
 const holder={},notifications=[],starts=[];let receipt={status:'running',task:{taskId:'repair-task',runId:'repair-run',deviceId:'original-device'}};
 const adapter={start:async input=>{starts.push(input);return receipt.task;},poll:async()=>receipt,notifyRepair:async value=>{notifications.push(value);return {delivered:true};}};
 return {holder,notifications,starts,adapter,setReceipt:r=>receipt=r,step:extra=>stepRepair({holder,policy:{enabled:true,notify:true},context,adapter,save(){},...extra})};
}
test('repair defaults on with notifications; invalid policy is rejected before admission',()=>{
 const input={version:1,name:'Fixture',cache:{directory:'~/.aglit-ai/pipelines/fixture'},stages:[{id:'build',command:'build'}]};
 assert.deepEqual(compilePipelineConfig(input).config.repair,{enabled:true,notify:true});
 assert.deepEqual(compilePipelineConfig({...input,repair:{enabled:false,notify:false}}).config.repair,{enabled:false,notify:false});
 for(const repair of [{enabled:'yes'},{notify:1},{employeeId:'another-device'}])assert.throws(()=>compilePipelineConfig({...input,repair}));
});
test('one durable original-device task notifies once and authorizes one fresh retry after closure',async()=>{
 const f=fixture();assert.equal((await f.step()).active,true);await f.step();assert.equal(f.starts.length,1);assert.equal(f.starts[0].node.employeeId,'original-worker');assert.equal(f.starts[0].cwd,'/owned/source');assert.match(f.starts[0].instruction,/Never edit its frozen source/);
 assert.deepEqual(f.notifications.map(x=>x.event),['started']);
 f.setReceipt({status:'succeeded',closureConfirmed:true,task:{taskId:'repair-task',runId:'repair-run',deviceId:'original-device'},result:{message:JSON.stringify(report()),truncated:false}});
 assert.equal((await f.step()).retry,true);assert.equal((await f.step()).retry,undefined);assert.equal(f.starts.length,1);assert.deepEqual(f.notifications.map(x=>x.event),['started','repaired']);
 const restored=JSON.parse(JSON.stringify(f.holder));assert.equal((await f.step({holder:restored})).retry,undefined);assert.equal(f.starts.length,1);
});
test('disabled repair stays idle; unavailable destination never substitutes another computer',async()=>{
 const f=fixture();await f.step({policy:{enabled:false,notify:true}});assert.equal(f.starts.length,0);assert.equal(f.notifications.length,0);
 await f.step({local:false});assert.equal(f.starts.length,0);assert.equal(f.holder.repair.phase,'blocked');assert.deepEqual(f.notifications.map(x=>x.event),['blocked']);
 const silent=fixture();await silent.step({local:false,policy:{enabled:true,notify:false}});assert.equal(silent.notifications.length,0);
});
test('uncertain admission survives restart without duplicate task creation',async()=>{
 const f=fixture();f.adapter.start=async()=>{f.starts.push('intent');throw Error('Connection ended after admission');};assert.equal((await f.step()).active,true);await f.step();assert.equal(f.starts.length,1);assert.equal(f.holder.repair.phase,'interrupted');
 const noAdmission=fixture();noAdmission.adapter.start=async()=>{throw Object.assign(Error('No original owner'),{pipelineAgentAdmissionNotStarted:true});};assert.equal((await noAdmission.step()).active,false);assert.equal(noAdmission.holder.repair.phase,'blocked');
});
test('read-only diagnosis cannot turn unknown native closure into a safe retry',async()=>{
 const f=fixture();const readOnly={...context,readOnly:true};await f.step({context:readOnly});assert.match(f.starts[0].instruction,/READ ONLY/);assert.match(f.starts[0].instruction,/Do not delete files or perform cleanup/);
 f.setReceipt({status:'succeeded',closureConfirmed:true,result:{message:JSON.stringify(report()),truncated:false}});const value=await f.step({context:readOnly});assert.equal(value.retry,undefined);assert.equal(f.holder.repair.phase,'blocked');assert.equal(f.holder.repair.result.retrySafe,false);
});
test('provider closure can be observed later without re-admission; malformed outcomes never retry',async()=>{
 const f=fixture();await f.step();f.setReceipt({status:'succeeded',closureConfirmed:false});assert.equal((await f.step()).active,true);assert.equal(f.holder.repair.phase,'interrupted');
 f.setReceipt({status:'succeeded',closureConfirmed:true,result:{message:'I fixed it',truncated:false}});assert.equal((await f.step()).retry,undefined);assert.equal(f.starts.length,1);assert.equal(f.holder.repair.phase,'failed');
 for(const value of [report({sourceCommit:'c'.repeat(40)}),report({commandId:'other'}),report({outcome:'blocked'}),{...report(),unknown:true}])assert.throws(()=>parseRepairResult({message:JSON.stringify(value),truncated:false},context));
});
test('capacity blocks are diagnosable while healthy review waits and operator pauses stay idle',()=>{
 assert.equal(repairable({status:'pending',waitReason:'Stage paused',attempts:[]}),false);
 assert.equal(repairable({status:'pending',waitReason:'Waiting for App Store review',attempts:[{exitCode:0}]}),false);
 assert.equal(repairable({status:'pending',waitReason:'No disk headroom',capacityWait:{},capacityRetryAt:Date.now()+30000,attempts:[]}),true);
 assert.equal(repairable({status:'succeeded',attempts:[]}),false);
 assert.equal(repairable({status:'pending',waitReason:'Waiting for publication',capacityRetryAt:Date.now(),attempts:[{exitCode:0}]}),false);
 assert.equal(repairable({status:'failed',attempts:[{closureConfirmed:true}]}),true);
});
test('actual destination reconciliation preserves failed native receipt while its same-device repair runs',async()=>{
 const code=fs.readFileSync(path.join(__dirname,'device-pipeline-external.cjs'),'utf8');const helper=code.slice(code.indexOf('  async function repairOnOriginalDevice(row){'),code.indexOf('  async function createNativeAuthorization('));
 let provider={status:'running',task:{taskId:'repair-task',runId:'repair-run',deviceId:'original-device'}},released=0,started=0;
 const native={token:'token',status:'failed',exitCode:1,executionStarted:true,closureConfirmed:true,completedAt:new Date().toISOString(),error:'Original failure'};
 const index={active:['receipt'],repairClaims:{}},row={id:'receipt',kind:'command',status:'running',sourceDeviceId:'source',pipelineId:context.pipelineId,runId:context.runId,nodeKey:context.commandId,sourceCommit:context.sourceCommit,attemptDirectory:'/owned/attempt',token:'token',executionStarted:true,repairContext:{...context,policy:{enabled:true,notify:true}}};
 const scope={stepRepair,isRepairActive,options:{agentAdapter:{start:async()=>{started++;return provider.task;},poll:async()=>provider,notifyRepair:async()=>({delivered:true})}},deps:{read:()=>native,isDraining:()=>false},index,path,sha:value=>crypto.createHash('sha256').update(value).digest('hex'),copy:structuredClone,instant:()=>new Date().toISOString(),save(){},saveRow(){},retainResult(){},releaseParentCustody:async()=>{released++;return true;}};
 vm.runInNewContext(helper+';this.observe=observe;',scope);
 await scope.observe(row);assert.equal(row.status,'running');assert.equal(row.closureConfirmed,false);assert.equal(native.status,'failed');assert.equal(released,0);assert.equal(started,1);
 provider={status:'succeeded',closureConfirmed:true,result:{message:JSON.stringify(report()),truncated:false}};await scope.observe(row);
 assert.equal(row.status,'failed');assert.equal(row.exitCode,1);assert.equal(row.closureConfirmed,true);assert.equal(released,1);assert.equal(index.active.length,0);assert.equal(native.status,'failed');assert.equal(JSON.parse(row.result.message).retrySafe,true);
});
test('actual origin reconciliation retains repair ownership and retries only the original closed command',async()=>{
 const code=fs.readFileSync(path.join(__dirname,'device-pipeline-service.cjs'),'utf8');
 const repairCode=code.slice(code.indexOf('  async function repairRun(value,run){'),code.indexOf('  async function advance(value)'));
 const ownerStart=code.indexOf('  function controllerOwnerReferences('),ownerEnd=code.indexOf('  async function controllerDrainInspection()',ownerStart);
 assert(ownerStart>=0&&ownerEnd>ownerStart,'Controller owner extraction must include its actual function');
 const ownerCode=code.slice(ownerStart,ownerEnd);
 const f=fixture(),node={key:context.commandId,enabledByDefault:true,employeeId:'original-worker'},command={id:node.key,key:node.key,status:'failed',attempts:[{id:'attempt',kind:'command',status:'failed',closureConfirmed:true}]};
 const run={...context,id:context.runId,config:{repair:{enabled:true,notify:true}},packagePath:'',nodes:[node],commands:[command]},value={id:context.pipelineId,activeRunId:run.id,gates:{}};
 const scope={stepRepair,repairable,isRepairActive,parseRepairResult,resourceRepair,path,process,clone:structuredClone,now:()=>new Date().toISOString(),saveRun(){},repo:()=>({}),attemptDirectory:(_run,a)=>'/owned/commands/'+a.id,state:{pipelines:{pipeline:value}},getRunRecord:()=>run,external:()=>({controllerOwnerReferences:()=>[]}),options:{agentAdapter:f.adapter,executionAdapter:{requiresRemote:async()=>false}}};
 vm.runInNewContext(repairCode+ownerCode+';this.repairRun=repairRun;this.owners=controllerOwnerReferences;',scope);
 await scope.repairRun(value,run);assert.equal(f.starts.length,1);assert.equal(command.status,'failed');assert.equal(scope.owners()[0].reference.task.taskId,'repair-task');
 f.setReceipt({status:'succeeded',closureConfirmed:true,result:{message:JSON.stringify(report()),truncated:false}});
 await scope.repairRun(value,run);assert.equal(command.status,'pending');assert.equal(scope.owners().length,0);assert.equal(command.attempts[0].status,'failed');
 command.status='failed';command.attempts.push({id:'retry',kind:'command',status:'failed',closureConfirmed:true});await scope.repairRun(value,run);await scope.repairRun(value,run);
 assert.equal(f.starts.length,1);assert.equal(f.notifications.filter(x=>x.event==='retry-failed').length,1);
});
test('actual notification adapter targets only the authenticated local owner and rejects mismatched task ownership',async()=>{
 const filename=path.resolve(__dirname,'../../desktop-app/api/src/services/core/device-pipeline-agent-adapter.ts'),source=fs.readFileSync(filename,'utf8');
 let method=source.slice(source.indexOf('    async notifyRepair('),source.indexOf('    async poll('));
 method=method.replace("await import('../remote/push-notification-service')",'await loadPush()');
 const js=require('esbuild').transformSync('const adapter={'+method+'};this.notify=adapter.notifyRepair;', {loader:'ts'}).code;
 const owner={deviceId:'original-device',employeeId:'agent',workspaceId:'workspace',ownerEmail:'owner@example.test'},sent=[];
 const scope={localOwner:async()=>owner,loadPush:async()=>({PushNotificationService:'push'}),dependencies:{resolve:()=>({sendToUser:async(...args)=>{sent.push(args);return [{success:true}];}})},APP_SCHEME:'aglit',URLSearchParams};
 vm.runInNewContext(js,scope);
 assert.equal((await scope.notify({event:'started',pipelineId:'p',runId:'r',commandId:'c',task:{...owner,taskId:'task'},summary:'SECRET diagnostic'})).delivered,true);
 assert.deepEqual(Array.from(sent[0][3].recipientEmails),[owner.ownerEmail]);assert.equal(sent[0][0],null);assert.doesNotMatch(JSON.stringify(sent),/SECRET/);
 await assert.rejects(scope.notify({event:'blocked',task:{...owner,ownerEmail:'other@example.test'}}),/owner differs/);assert.equal(sent.length,1);
});
test('actual Pipeline admission takes current device model settings instead of employee defaults',async()=>{
 const filename=path.resolve(__dirname,'../../desktop-app/api/src/services/core/device-pipeline-agent-adapter.ts'),source=fs.readFileSync(filename,'utf8');
 const method=source.slice(source.indexOf('    async start('),source.indexOf('    async notifyRepair('));
 const js=require('esbuild').transformSync('const adapter={'+method+'};this.start=adapter.start;', {loader:'ts'}).code;
 const owner={deviceId:'original-device',employeeId:'original-worker',workspaceId:'workspace',ownerEmail:'owner@example.test'},created=[],queued=[];
 let configured={chatProvider:'grok',chatModel:'device-model',reasoningEffort:'high'};
 const scope={storage:{},localOwner:async()=>owner,systemSettings:{getSettings:async()=>({providerSettings:configured})},
  getManagedWorkspaceAgent:async()=>({id:owner.employeeId,providerSettings:{chatProvider:'codex',chatModel:'employee-model'}}),
  getManagedWorkspaceDeviceAssignments:async()=>[{primaryLaptopDeviceId:owner.deviceId,employeeId:owner.employeeId}],
  normalizeProviderInput:value=>value||null,normalizeProviderReasoningEffort:value=>value,PROVIDER_DEFAULT_MODEL_SELECTION:'default',randomUUID:crypto.randomUUID,
  tasks:{createTask:async input=>{created.push(input);return {id:'task-'+created.length};}},
  enqueue:{enqueue:async input=>{queued.push(input);return {run:{id:'run-'+queued.length,state:'queued'}};}}};
 vm.runInNewContext(js,scope);
 await scope.start({...context,instruction:'Run the original workflow',admissionKey:'first'});
 let args=created[0].sequence.tool.config.arguments;
 assert.equal(args.provider,'grok');assert.equal(args.chat_model,'device-model');assert.equal(args.reasoning_effort,'high');assert.equal(args.model_connection_source,'device');
 assert.equal(created[0].sequence.tool.config.employeeId,owner.employeeId);assert.equal(queued[0].trigger.payload.sourceCommit,context.sourceCommit);
 configured={chatProvider:'codex'};
 await scope.start({...context,instruction:'Repair this workflow',admissionKey:'second',repair:true});
 args=created[1].sequence.tool.config.arguments;
 assert.equal(args.provider,'codex');assert.equal(args.chat_model,'default');assert.equal(Object.hasOwn(args,'reasoning_effort'),false);
 assert.equal(created[1].name,'Repair blocked pipeline');
 configured={};
 await assert.rejects(scope.start({...context,instruction:'No provider configured',admissionKey:'third'}),error=>error.pipelineAgentAdmissionNotStarted===true);
 await assert.rejects(scope.start({...context,node:{employeeId:'other-employee'},instruction:'Wrong employee',admissionKey:'mismatch'}),/original laptop/);
 assert.equal(created.length,2);assert.equal(queued.length,2);
});
test('repair task owns routine unblocking without asking the owner to coordinate viewers',async()=>{
 const f=fixture();await f.step();
 assert.match(f.starts[0].instruction,/You own unblocking this Pipeline through verified completion/);
 assert.match(f.starts[0].instruction,/do not ask the owner to identify or close viewing sessions/);
 assert.match(f.starts[0].instruction,/preserve executing tasks and provider work/);
});
test('Pipeline connection source persists and uses the device pool rather than employee routing defaults',async()=>{
 const esbuild=require('esbuild'),chat=fs.readFileSync(path.resolve(__dirname,'../../desktop-app/api/src/services/tool/first-party-providers/system/tools/chat-tool.ts'),'utf8');
 const method=chat.slice(chat.indexOf('  private async persistSessionContext('),chat.indexOf('  private resolvePreferredProjectPath(')).replace('private async persistSessionContext','async persistSessionContext');
 let saved;
 const persistence={fs:{existsSync:()=>false},path,Date,console,writeSessionConfigFile:async(_file,value)=>{saved=value;}};
 vm.runInNewContext(esbuild.transformSync('const adapter={'+method+'};this.persist=adapter.persistSessionContext;',{loader:'ts'}).code,persistence);
 await persistence.persist('/isolated-session','codex','default',null,null,null,null,null,null,null,'device');
 assert.equal(saved.modelConnectionSource,'device');assert.equal(saved.providerSettings.chatModel,'default');
 const broker=fs.readFileSync(path.resolve(__dirname,'../../desktop-app/api/src/services/provider/model-connection-broker.ts'),'utf8');
 const begin=broker.indexOf('export async function resolveUserModelConnectionId('),end=broker.indexOf('/** Native-only composition.',begin);
 let snapshot={proxying_enabled:true,selection:{status:'selected',connection_id:'local:pool:device'},connections:[
  {id:'local:codex:employee',kind:'local',available:true,models:[{id:'gpt-6.1-sol',provider:'codex'}]},
  {id:'local:codex:device',kind:'local',available:true,models:[{id:'gpt-6.1-sol',provider:'codex'}]},
  {id:'local:pool:device',kind:'local',available:true,models:[{id:'gpt-6.1-sol',provider:'codex'}]},
 ]};
 const brokerScope={userModelConnections:async()=>({snapshot:async()=>snapshot})};
 vm.runInNewContext(esbuild.transformSync(broker.slice(begin,end).replace(/^export /,'')+';this.resolve=resolveUserModelConnectionId;',{loader:'ts'}).code,brokerScope);
 const handler=fs.readFileSync(path.resolve(__dirname,'../../desktop-app/api/src/services/provider/provider-request-handler.ts'),'utf8');
 const block=handler.slice(handler.indexOf('      const useSystemConnectionSettings ='),handler.indexOf('      const catalogSelection = await resolveCustomerHarnessSelection('));
 const routing={providerSource:'agent',sessionConfigProviderSource:undefined,sessionModelConnectionSource:saved.modelConnectionSource,systemSettingsService:{getSettings:async()=>({providerSettings:{useModelProxy:true}})},
  sessionConfigUseModelProxy:undefined,effectiveAgentProviderSettings:{useModelProxy:false,chatEndpointId:'local:codex:employee'},
  effectiveProviderForAgent:'codex',storageManager:{},hasUserModelConnectionBroker:()=>true,
  resolveUserModelConnectionId:brokerScope.resolve,resolveModelProxyPreference:require('../../runtime-api/provider/account-model.cjs').resolveModelProxyPreference};
 vm.runInNewContext(esbuild.transformSync('this.resolve=async()=>{'+block+'return directCodexConnectionId;};',{loader:'ts'}).code,routing);
 assert.equal(await routing.resolve(),'local:pool:device');
 routing.sessionModelConnectionSource=undefined;assert.equal(await routing.resolve(),'local:codex:employee');
 routing.sessionModelConnectionSource='device';routing.systemSettingsService={getSettings:async()=>({providerSettings:{useModelProxy:false,chatEndpointId:'local:codex:device'}})};
 assert.equal(await routing.resolve(),'local:codex:device');
 routing.systemSettingsService={getSettings:async()=>({providerSettings:{useModelProxy:true}})};
 snapshot={...snapshot,selection:{status:'unavailable',connection_id:null}};
 await assert.rejects(routing.resolve(),/Choose a configured model proxy account/);
});
test('canonical chat schema accepts device routing and rejects unknown sources or connection arguments',()=>{
 const esbuild=require('esbuild'),source=fs.readFileSync(path.resolve(__dirname,'../../types/src/generated/tool-schemas.ts'),'utf8'),module={exports:{}};
 vm.runInNewContext(esbuild.transformSync(source,{loader:'ts',format:'cjs'}).code,{module,exports:module.exports});
 const schema=module.exports.getToolActionInputSchema('p1_chat','send_message');
 const Ajv=require('ajv'),validate=new Ajv({strict:false}).compile(schema);
 assert.equal(validate({action:'send_message',message:'Run the admitted workflow',model_connection_source:'device'}),true);
 assert.equal(validate({action:'send_message',message:'Invalid',model_connection_source:'employee'}),false);
 assert.equal(validate({action:'send_message',message:'Unknown alias',modelConnectionSource:'device'}),false);
 assert.equal(validate({action:'send_message',message:'Unknown authority',model_connection_id:'untrusted-account'}),false);
});
test('device reasoning defaults bypass employee effort while preserving explicit and ordinary precedence',()=>{
 const esbuild=require('esbuild'),handler=fs.readFileSync(path.resolve(__dirname,'../../desktop-app/api/src/services/provider/provider-request-handler.ts'),'utf8');
 const start=handler.indexOf('      const effectiveReasoningEffort ='),end=handler.indexOf('      const resolvedChatModel =',start);
 const scope={sessionModelConnectionSource:'device',connectionSettings:{},normalizedRequestBodyReasoningEffort:null,sessionReasoningEffortOverride:null,
  hasSessionReasoningEffortOverride:false,agentConfig:{},sessionConfigReasoningEffort:'xhigh',agentReasoningEffort:'xhigh',systemDefaultReasoningEffort:'medium',
  normalizeProviderReasoningEffort:value=>['low','medium','high','xhigh'].includes(value)?value:null};
 vm.runInNewContext(esbuild.transformSync('this.resolve=()=>{'+handler.slice(start,end)+'return effectiveReasoningEffort;};',{loader:'ts'}).code,scope);
 const envStart=handler.indexOf('      const getAdditionalEnvForInvocationAttempt ='),envEnd=handler.indexOf('      let observedProviderSessionFinalized',envStart);
 const environment={buildTaskWorkflowContextEnvironment:()=>({}),sessionConfigTaskId:undefined,sessionConfigParentTaskId:undefined,sessionConfigTaskRunId:undefined,
  actualSessionId:'isolated-session',directCodexConnectionId:undefined,sessionAutoApproveTools:false,modelConnectionEnv:undefined,effectiveReasoningEffort:null};
 vm.runInNewContext(esbuild.transformSync(handler.slice(envStart,envEnd)+';this.resolve=getAdditionalEnvForInvocationAttempt;',{loader:'ts'}).code,environment);
 const check=(expected)=>{const actual=scope.resolve();assert.equal(actual,expected);environment.effectiveReasoningEffort=actual;
  const env=environment.resolve('codex');assert.equal(env?.AGLIT_CODEX_REASONING_EFFORT,expected??undefined);return env;};
 const defaultEnv=check(null);
 assert.equal(require('../../runtime-api/provider/codex-config.cjs').resolveCodexDefaultSettings(defaultEnv).reasoningEffort,'medium');
 scope.connectionSettings={reasoningEffort:'high'};check('high');
 scope.normalizedRequestBodyReasoningEffort='low';check('low');
 scope.normalizedRequestBodyReasoningEffort=null;scope.sessionReasoningEffortOverride='medium';check('medium');
 scope.sessionReasoningEffortOverride=null;scope.sessionModelConnectionSource=undefined;scope.sessionConfigReasoningEffort=null;check('xhigh');
 scope.sessionConfigReasoningEffort='high';check('high');
});

test('actual capacity repair admits once, needs original closed pre-spawn records, and retries once',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'device-pipeline-service.cjs'),'utf8');
 const code=source.slice(source.indexOf('  async function repairRun(value,run){'),source.indexOf('  async function advance(value)'));
 for(const proof of ['closed','unknown','mismatched-token','missing-token','empty-token']){
  const f=fixture(),id='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',node={key:context.commandId,command:'build',enabledByDefault:true};
  const command={id:node.key,key:node.key,status:'pending',waitReason:'Native disk admission is waiting',capacityRetryAt:Date.now()+30000,capacityWait:{attemptId:id,reason:'Available disk below ordinary floor'},attempts:[]};
  const run={...context,id:context.runId,config:{repair:{enabled:true,notify:true}},packagePath:'',nodes:[node],commands:[command]},value={gates:{}};
  const launch={token:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',runId:run.id,sourceCommit:run.sourceCommit,configRevision:run.configRevision,script:'build'};
  const receipt={token:proof==='mismatched-token'?'cccccccc-cccc-cccc-cccc-cccccccccccc':'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',status:'waiting',closureConfirmed:proof!=='unknown',executionStarted:false,capacityReason:'disk'};
  if(proof==='missing-token'){delete launch.token;delete receipt.token;}if(proof==='empty-token'){launch.token=receipt.token='';}
  const scope={stepRepair,repairable,isRepairActive,parseRepairResult,resourceRepair,path,process,clone:structuredClone,now:()=>new Date().toISOString(),saveRun(){},repo:()=>({}),state:{},attemptDirectory:(_run,a)=>'/owned/commands/'+a.id,read:file=>file.endsWith('launch.json')?launch:receipt,options:{agentAdapter:f.adapter,executionAdapter:{requiresRemote:async()=>false}}};
  vm.runInNewContext(code+';this.repairRun=repairRun;',scope);
  await scope.repairRun(value,run);await scope.repairRun(value,run);assert.equal(f.starts.length,1);
  const launchStart=source.indexOf("    for(const node of run.nodes){const command=run.commands.find(item=>item.id===node.key);if(command.status!=='pending'||isRepairActive(command.repair)"),launchEnd=source.indexOf("    if(run.commands.every(item=>['succeeded','failed','interrupted','skipped'].includes(item.status)",launchStart);
  assert(launchStart>=0&&launchEnd>launchStart,'Actual ready-command loop must be extracted');
  const launchLoop=source.slice(launchStart,launchEnd);
  let launches=0;const ready={run,value,isRepairActive,resourceRepair,state:scope.state,Date,launch:async()=>{launches++;}};vm.runInNewContext('this.admitReady=async()=>{'+launchLoop+'};',ready);await ready.admitReady();assert.equal(launches,0);
  assert.equal(f.starts[0].readOnly,proof!=='closed');assert.match(f.starts[0].instruction,/exact before\/after deletion ledger/);assert.match(f.starts[0].instruction,/Never reduce disk\/memory floors/);assert.match(f.starts[0].instruction,/Preserve needed source, compiler dependencies/);
  f.setReceipt({status:'succeeded',closureConfirmed:true,result:{message:JSON.stringify(report()),truncated:false}});
  await scope.repairRun(value,run);await scope.repairRun(value,run);assert.equal(f.starts.length,1);
  if(proof==='closed'){assert.equal(command.repair.retried,true);assert.equal(command.capacityRetryAt,undefined);assert.equal(command.status,'pending');}
  else{assert.equal(command.repair.retried,undefined);assert.equal(command.repair.result.retrySafe,false);assert.equal(command.repair.phase,'blocked');}
 }
});
test('failed workflow diagnosis is eligible but successful workflow needs no repair',()=>{
 assert.equal(repairable({status:'failed',attempts:[{kind:'agent',closureConfirmed:true}]}),true);
 assert.equal(repairable({status:'succeeded',attempts:[{kind:'agent',closureConfirmed:true}]}),false);
});
