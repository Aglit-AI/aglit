const {test}=require('node:test');
const assert=require('node:assert/strict');
const {listModelConnections,chooseModelConnection}=require('./model-connections.cjs');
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
