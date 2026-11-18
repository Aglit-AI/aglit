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
test('interactive setup preselects the saved provider and lets the user change it',async()=>{
 const connections=[{id:'local:codex',name:'Codex',kind:'local',available:true,models:[{id:'model',provider:'codex'}]},{id:'local:other',name:'Other account',kind:'local',available:true,models:[{id:'other',provider:'codex'}]}];const calls=[];
 const result=await chooseModelConnection(async(action,input)=>{calls.push([action,input]);return{connections,preferred_connection_id:'local:codex',selection:{status:'selected',connection_id:input?.connection_id||'local:codex'}};},{selectChoice:async(values,preferred)=>{assert.equal(preferred,'local:codex');assert.equal(values.length,2);return 'local:other'}});
 assert.equal(result.connectionId,'local:other');assert.deepEqual(calls,[['models-list',undefined],['models-list',{local_only:'true'}]]);
});

test('interactive model selection can show local accounts while peer discovery is pending', async () => {
  const local = { id: 'local:codex', kind: 'local', available: true, models: [{ provider: 'codex', id: 'model' }] };
  const pool = { ...local, id: 'remote:peer:pool', kind: 'remote', source_connection_id: 'local:team-pool:codex' };
  const view = connections => ({ connections, selection: { status: 'choice-required' } });
  let finishDiscovery;
  const discovery = new Promise(resolve => { finishDiscovery = resolve; });
  let promptCount = 0;
  const result = await chooseModelConnection((_action, fields) => fields?.local_only ? view([local]) : discovery, {
    async selectChoice(choices, _preferred, _allowDeferred, discoveryPending) {
      if (++promptCount === 1) {
        assert.equal(discoveryPending, true);
        assert.deepEqual(choices, [local]);
        finishDiscovery(view([local, pool]));
        return { showAll: true };
      }
      assert.deepEqual(choices, [local, pool]);
      return { connectionId: pool.id, provider: 'codex', modelId: 'model' };
    },
  });
  assert.equal(result.connectionId, pool.id);
  assert.equal(promptCount, 2);
});
test('Codex import uses its explicit native action and retired proxy toggles stay unavailable',async()=>{
 const calls=[];const control=async(...args)=>{calls.push(args);return{}};
 await modelCommand(control,'import','codex',{home:'/private/codex-brian',name:'Brian'});
 await assert.rejects(modelCommand(control,'proxying','on',{}));
 assert.deepEqual(calls,[['models-import',{provider_id:'codex',home:'/private/codex-brian',name:'Brian'}]]);
 for(const values of [{home:'relative',name:'Brian'},{home:'/private/home',name:'Brian',token:'no'},{home:'/private/home',name:'\nBrian'}])
  await assert.rejects(modelCommand(control,'import','codex',values));
 await assert.rejects(modelCommand(control,'proxying','true',{}));assert.equal(calls.length,1);
});
test('models setup invokes native activation rather than saving only a preference',async()=>{
 const calls=[];const view={connections:[{id:'local:codex',kind:'local',available:true,models:[{provider:'codex',id:'gpt-test'}]}],selection:{status:'selected',connection_id:'local:codex'}};
 const result=await modelCommand(async(action,fields)=>{calls.push([action,fields]);return action==='models-list'?view:{useModelProxy:true}},'setup',undefined,{});
 assert.equal(result.useModelProxy,true);assert.deepEqual(calls,[['models-list',undefined],['models-setup',{connection_id:'local:codex'}]]);
});

test('provider-specific CLI defaults use the team pool while preserving an explicit saved account', async () => {
  const account = { id: 'local:codex', kind: 'local', available: true, models: [{ id: 'model', provider: 'codex' }] };
  const pool = { ...account, id: 'local:team-pool:fixture' };
  for (const preferred of [null, account.id]) {
    const selected = preferred ?? pool.id;
    const calls = [];
    const result = await chooseModelConnection(async action => {
      calls.push(action);
      assert.equal(action, 'models-list');
      return { connections: [account, pool], preferred_connection_id: preferred,
        selection: { status: 'selected', connection_id: selected } };
    }, { provider: 'codex' });
    assert.equal(result.connectionId, selected);
    assert.deepEqual(calls, ['models-list']);
  }
});

test('an unavailable saved connection does not switch to the team pool during provider-specific CLI setup', async () => {
  const pool = { id: 'local:team-pool:fixture', kind: 'local', available: true, models: [{ id: 'model', provider: 'codex' }] };
  const calls = [];
  await assert.rejects(chooseModelConnection(async action => {
    calls.push(action);
    return { connections: [pool], preferred_connection_id: 'local:missing',
      selection: { status: 'preferred-unavailable', connection_id: null } };
  }, { provider: 'codex' }), /saved model connection is unavailable/);
  assert.deepEqual(calls, ['models-list']);
});
