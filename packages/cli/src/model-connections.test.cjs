const {test}=require('node:test');
const assert=require('node:assert/strict');
const {listModelConnections,chooseModelConnection,modelCommand}=require('./model-connections.cjs');
const endpoint={id:'remote:host',device_id:'host',identity_fingerprint:'a'.repeat(64),name:'Host',kind:'remote',available:false,models:[]};
test('passive discovery never connects a model endpoint',async()=>{
  const calls=[];
  const result=await listModelConnections(async action=>{calls.push(action);return{connections:[endpoint],selection:{status:'setup-required',connection_id:null}};});
  assert.equal(result.connections.length,1);assert.deepEqual(calls,['models-list']);
});
test('explicit init reconnects only its saved endpoint',async()=>{
  const calls=[];
  const selected={connections:[{...endpoint,available:true,models:[{id:'model',provider:'codex'}]}],preferred_connection_id:endpoint.id,selection:{status:'selected',connection_id:endpoint.id}};
  const result=await chooseModelConnection(async(action,input)=>{calls.push([action,input]);
    if(action==='models-list')return{...selected,connections:[endpoint,{...endpoint,id:'remote:other',device_id:'other'}],selection:{status:'preferred-unavailable',connection_id:endpoint.id}};
    assert.equal(action,'models-register');assert.equal(input.device_id,'host');return selected;
  });
  assert.equal(result.connectionId,endpoint.id);assert.equal(calls.length,2);
});
test('an unavailable saved local connection cannot trigger remote authentication',async()=>{
  const calls=[];await assert.rejects(chooseModelConnection(async action=>{calls.push(action);return{connections:[endpoint],preferred_connection_id:'local:missing',selection:{status:'preferred-unavailable',connection_id:'local:missing'}};}),/saved model connection is unavailable/);
  assert.deepEqual(calls,['models-list']);
});
test('Copilot login requires an explicit command and exposes only its native login view',async()=>{
  const calls=[],view={phase:'waiting',attempt_id:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',user_code:'ABCD-EFGH',verification_uri:'https://github.com/login/device'};
  const result=await modelCommand(async(action,input)=>{calls.push([action,input]);return view;},'login','copilot',{});
  assert.equal(result,view);assert.deepEqual(calls,[['models-login',{provider_id:'copilot'}]]);
});
test('Copilot login status preserves the exact attempt binding',async()=>{
  const calls=[],attempt='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const result=await modelCommand(async(action,input)=>{calls.push([action,input]);return{phase:'connected',attempt_id:attempt,connection_id:'local:copilot:123'};},'login-status','copilot',{attempt});
  assert.equal(result.phase,'connected');assert.deepEqual(calls,[['models-login-status',{provider_id:'copilot',attempt_id:attempt}]]);
});
test('Copilot reauthentication is forwarded only for an explicit boolean login option',async()=>{
  const calls=[];
  await modelCommand(async(action,input)=>{calls.push([action,input]);return{phase:'waiting'};},'login','copilot',{reauth:true});
  assert.deepEqual(calls,[['models-login',{provider_id:'copilot',reauth:'true'}]]);
});
test('false, string and misplaced reauthentication options fail before native control',async()=>{
  let calls=0;const control=async()=>{calls++;throw Error('must not execute')};
  for(const reauth of [false,'true','false',1,null])await assert.rejects(modelCommand(control,'login','copilot',{reauth}));
  await assert.rejects(modelCommand(control,'login-status','copilot',{attempt:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',reauth:true}));
  await assert.rejects(modelCommand(control,'list',undefined,{reauth:true}));
  assert.equal(calls,0);
});
test('invalid login providers, attempts and credential overrides fail before native control',async()=>{
  let calls=0;const control=async()=>{calls++;throw Error('must not execute')};
  for(const [command,id,values] of [
    ['login','claude',{}],['login','copilot',{attempt:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'}],
    ['login','copilot',{token:'injected'}],['login-status','copilot',{}],
    ['login-status','copilot',{attempt:'not-an-attempt'}],['login-status','copilot',{attempt:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',code:'injected'}],
  ])await assert.rejects(modelCommand(control,command,id,values));
  assert.equal(calls,0);
});
