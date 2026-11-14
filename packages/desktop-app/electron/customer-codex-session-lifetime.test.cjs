const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {transformSync}=require('esbuild');
function load(acquire){
 const module={exports:{}};
 const code=transformSync(fs.readFileSync(path.join(__dirname,'customer-codex-session-lifetime.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
 vm.runInNewContext(code,{module,exports:module.exports,WeakMap,Map,Error,require(id){assert.equal(id,'./customer-codex-session');return{acquireCustomerCodexSession:acquire}}});
 return module.exports.acquireRetainedCustomerCodexSession;
}
const deps={home:'/fixture/account',binding:'original-owner:account'};
test('concurrent and later reads retain one owner until the original account lifetime ends',async()=>{
 let opens=0,closes=0;const session={credential:async()=>Buffer.from('fixture'),close:async()=>{closes++}};
 const get=load(async()=>{opens++;return session});const lifetime=new AbortController();
 const [a,b]=await Promise.all([get(deps,lifetime.signal),get(deps,lifetime.signal)]);
 assert.equal(a,b);assert.equal(opens,1);assert.equal(closes,0);
 assert.equal(await get(deps,lifetime.signal),a);assert.equal(closes,0);
 await assert.rejects(get({...deps,binding:'foreign-owner'},lifetime.signal),/binding changed/);
 lifetime.abort();await new Promise(setImmediate);assert.equal(closes,1);
 await assert.rejects(get(deps,lifetime.signal));assert.equal(opens,1);
});
test('revocation while acquisition is pending closes the acquired reference and returns no capability',async()=>{
 let resolve,closes=0;const get=load(()=>new Promise(done=>{resolve=done}));const lifetime=new AbortController();
 const pending=get(deps,lifetime.signal);lifetime.abort();resolve({close:async()=>{closes++}});
 await assert.rejects(pending);assert.equal(closes,1);
});
test('failed acquisition can retry without sharing ownership across account lifetimes',async()=>{
 let opens=0,closes=0;const get=load(async()=>{if(++opens===1)throw Error('busy');return{close:async()=>{closes++}}});
 const first=new AbortController(),second=new AbortController();
 await assert.rejects(get(deps,first.signal),/busy/);
 const a=await get(deps,first.signal),b=await get(deps,second.signal);assert.notEqual(a,b);assert.equal(opens,3);
 first.abort();second.abort();await new Promise(setImmediate);assert.equal(closes,2);
});






test('the actual imported account reader retains its session until account revocation',async()=>{
 const os=require('node:os');const home=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-lifetime-'));
 let auth=JSON.stringify({auth_mode:'chatgpt',tokens:{account_id:'fixture-account',access_token:'test.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+600})).toString('base64url')+'.fixture',refresh_token:'fixture-refresh',id_token:'fixture-id'}});
 fs.writeFileSync(path.join(home,'auth.json'),auth,{mode:0o600});
 let opens=0,closes=0,references=0,binding;
 const acquire=async deps=>{
  if(references&&binding!==deps.binding)throw Error('Original account refresh binding changed');
  opens++;references++;binding=deps.binding;let closed=false;
  return{credential:async()=>Buffer.from(auth),close:async()=>{if(!closed){closed=true;closes++;references--}}};
 };
 const retain=load(acquire),module={exports:{}};const lifetime=new AbortController();
 const imports={
  './customer-codex-session':{acquireCustomerCodexSession:acquire},
  './customer-codex-session-lifetime':{acquireRetainedCustomerCodexSession:retain},
  './computer-use-account-file.cjs':{readComputerUseAccountCredential:async()=>Buffer.from(auth)},
  './codex-account-quota':{codexAccountQuotaAvailable:async()=>true},
  './model-credential-info':{modelCredentialEmail:()=>null},
  '@aglit-ai/runtime-api/provider/model-account-identity':{modelAccountKey:()=> 'fixture-key'},
  '@aglit-ai/runtime-api/provider/codex-voice':{codexVoicePlanEligible:()=>false},
  '../../model-proxy-service/src/codex-account-models':{readCodexAccountModels:async()=>({models:[{id:'gpt-test',name:'Test'}]})},
 };
 const source=process.env.AGLIT_ACCOUNT_LIFETIME_SOURCE||path.join(__dirname,'computer-use-model-connection.ts');
 const code=transformSync(fs.readFileSync(source,'utf8'),{loader:'ts',format:'cjs',supported:{'dynamic-import':false}}).code;
 vm.runInNewContext(code,{module,exports:module.exports,Buffer,process,AbortController,AbortSignal,require(id){if(id.startsWith('node:'))return require(id);return imports[id]||{}}});
 try{
  const owner=async()=>lifetime.signal.throwIfAborted();
  const connection=await module.exports.localCodexModelConnection('fixture-owner',owner,{home,id:'fixture-import',name:'Fixture',accountId:'fixture-account'},lifetime.signal);
  await connection.readCredential('gpt-test');await connection.readCredential('gpt-test');
  assert.equal(opens,1,'all catalog and inference credential reads share the retained owner');
  assert.equal(closes,0,'reading a credential must not retire its periodic refresh owner');
  const validation=await module.exports.localCodexModelConnection('fixture-owner',owner,{home,id:'local:codex:import-check',name:'Reconnect'});
  assert.equal(validation.available,true,'one-off validation can share the same original account home');
  assert.equal(references,1,'validation closes only its own references');const validationCloses=closes;
  auth=JSON.stringify({...JSON.parse(auth),tokens:{...JSON.parse(auth).tokens,account_id:'foreign-account'}});
  await assert.rejects(connection.readCredential('gpt-test'),/Original Codex account changed/);
  lifetime.abort();await new Promise(setImmediate);assert.equal(closes,validationCloses+1);assert.equal(references,0);
  await assert.rejects(connection.readCredential('gpt-test'));
 }finally{lifetime.abort();fs.rmSync(home,{recursive:true,force:true})}
});
