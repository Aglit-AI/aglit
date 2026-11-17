'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const transport=require('../src/control.cjs');
const {managementCommand,options}=require('../src/management.cjs');
const employee='11111111-1111-4111-8111-111111111111',session='22222222-2222-4222-8222-222222222222',run='33333333-3333-4333-8333-333333333333',pipeline='pipeline-test',source='a'.repeat(40);
function fixture(t,{owned=true,selectedSource=source}={}){
 const previous=transport.control,calls=[];t.after(()=>{transport.control=previous;});
 transport.control=async(_config,action,_fields,input)=>{
  assert.equal(action,'sdk-request');calls.push(input);
  if(input.method==='GET')return {installedEmployeeId:employee};
  if(input.path==='/chats/init')return {sessionId:session};
  const body=input.body,args=body.params.arguments;let value={};
  if(args.action==='get'&&body.params.name==='p1_pipeline')value={activeRunId:run,gateRevision:7,currentRun:{id:run,sourceCommit:selectedSource}};
  if(args.action==='get'&&body.params.name==='p1_chat')value=owned?{success:true,conversation:{}}:{success:false};
  if(args.action==='promote'){
   if(body._meta?.sessionId!==session||body._meta?.conversationSessionId!==session)throw Error('Cannot request tool approval without a durable session path.');
   value={id:run,status:'running'};
  }
  return {jsonrpc:'2.0',id:body.id,result:{_meta:{result:value}}};
 };
 return calls;
}
const values={'to':'prod','run':run,'source':source,'request-id':'44444444-4444-4444-8444-444444444444'};
test('standalone promotion creates a canonical durable approval chat',async t=>{
 const calls=fixture(t);const result=await managementCommand('unused',null,'pipelines-promote',pipeline,values);
 assert.equal(result.run_id,run);const init=calls.find(c=>c.path==='/chats/init');assert.deepEqual(init.body,{employeeId:employee,focus:false,context:'CLI Pipeline promotion'});
 const mutations=calls.filter(c=>c.body?.params?.arguments.action==='promote');assert.equal(mutations.length,1);assert.equal(mutations[0].body.params.arguments.request_id,values['request-id']);
});
test('an explicit original session is verified and reused without another chat',async t=>{
 const calls=fixture(t);assert(options['pipelines-promote'].includes('source-session'));
 await managementCommand('unused',null,'pipelines-promote',pipeline,{...values,'source-session':session});
 assert(!calls.some(c=>c.path==='/chats/init'));assert(calls.some(c=>c.body?.params?.name==='p1_chat'&&c.body.params.arguments.session_id===session));
});
test('an unavailable original session prevents promotion',async t=>{
 const calls=fixture(t,{owned:false});await assert.rejects(managementCommand('unused',null,'pipelines-promote',pipeline,{...values,'source-session':session}),/Tool action failed/);
 assert(!calls.some(c=>c.body?.params?.arguments.action==='promote'));
});
test('a changed candidate causes no chat creation or promotion',async t=>{
 const calls=fixture(t,{selectedSource:'b'.repeat(40)});await assert.rejects(managementCommand('unused',null,'pipelines-promote',pipeline,values),/Pipeline candidate changed/);
 assert(!calls.some(c=>c.path==='/chats/init'||c.body?.params?.arguments.action==='promote'));
});
