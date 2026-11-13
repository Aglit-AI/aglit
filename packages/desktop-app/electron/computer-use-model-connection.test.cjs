const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {transformSync}=require('esbuild');

test('a private account exposes metadata and rejects unknown models or a revoked owner',async()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-account-host-'));fs.chmodSync(home,0o700);
 const token='test.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+600})).toString('base64url')+'.fixture';
 fs.writeFileSync(path.join(home,'auth.json'),JSON.stringify({tokens:{access_token:token,account_id:'fixture-account'}}),{mode:0o600});
 let authorized=true,dispatches=0,responseStatus=0,invalidations=0;
 const fixture={exports:{}};
 const metadata={exports:{}};
 vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'model-credential-info.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,{module:metadata,exports:metadata.exports,Buffer});
 const imports={
  '@aglit-ai/runtime-api/node/providers/original-grok-credential':{},
  '@aglit-ai/runtime-api/node/providers/discovered-grok-connection':{},
  './native-inference-binding':{},
  '../api/src/utils/model-python-runtime':{ensureModelPythonRuntime:async()=>{}},
  '@aglit-ai/runtime-api/provider/codex-voice':require('../../runtime-api/provider/codex-voice.cjs'),
  './model-credential-info':metadata.exports,
  './computer-use-account-file.cjs':{readComputerUseAccountCredential:()=>fs.readFileSync(path.join(home,'auth.json'))},
  '@aglit-ai/runtime-api/node/providers/local-model-connections':{mountLocalModelConnection(){}},
  './codex-account-quota':{codexAccountQuotaAvailable:async()=>true,invalidateCodexAccountQuota(){invalidations++}},
  '@aglit-ai/runtime-api/node/providers/litellm-account-transport':{createLiteLLMAccountTransport(){return{close(){},dispatch(){dispatches++;if(responseStatus)return{response:new Response('quota',{status:responseStatus}),release:async()=>{}};throw Error('Must not dispatch')}}}},
  '../../model-proxy-service/src/codex-account-models':{async readCodexAccountModels(){return{models:[{id:'gpt-test',name:'Test'}]}}},
  '../api/src/utils/python-env':{getVenvPythonPath(){return path.join(home,'missing-python')}},
  '../api/src/utils/path-manager':{PathManager:{getProviderHomes(){return{codex:{configDir:home}}}}},
 };
 const code=transformSync(fs.readFileSync(path.join(__dirname,'computer-use-model-connection.ts'),'utf8'),{loader:'ts',format:'cjs'}).code;
 vm.runInNewContext(code,{module:fixture,exports:fixture.exports,Buffer,process,AbortController,AbortSignal,require(id){if(id.startsWith('node:'))return require(id);if(id in imports)return imports[id];throw Error('Unexpected import '+id)}});
 try{
  const connection=await fixture.exports.localCodexModelConnection('fixture-owner',async()=>{if(!authorized)throw Error('Owner changed')});
  assert.equal(connection.available,true);
  assert.equal(connection.credentialInfo.location,path.join(home,'auth.json'));
  assert.equal(connection.credentialInfo.email,null);
  const credential=await connection.readCredential('gpt-test');assert.equal(credential.apiKey,token);
  await assert.rejects(connection.readCredential('unknown'),/unavailable/);
  await assert.rejects(connection.dispatch({model:'gpt-test'},new AbortController().signal),/Must not dispatch/);
  assert.equal(dispatches,1);
  responseStatus=429;const exhausted=await connection.dispatch({model:'gpt-test'},new AbortController().signal);
  assert.equal(exhausted.response.status,429);assert.equal(invalidations,1);await exhausted.release();
  authorized=false;await assert.rejects(connection.readCredential('gpt-test'),/Owner changed/);
 }finally{fs.rmSync(home,{recursive:true,force:true})}
});
