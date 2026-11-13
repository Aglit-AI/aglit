'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {providerSettings,bindProviderSecrets}=require('./provider-settings.cjs');
const configuration=()=>({realtime:{provider:'cloudflare',appId:'existing-staging-app',apiTokenEnv:'AUTH_REALTIME_TOKEN'}});
test('explicit existing realtime app uses only its referenced private token',()=>{
 const settings=providerSettings(configuration());
 assert.deepEqual(settings.vars,{CLOUDFLARE_REALTIME_APP_ID:'existing-staging-app'});
 assert.deepEqual(settings.secretNames,['AUTH_REALTIME_TOKEN']);
 assert.deepEqual(bindProviderSecrets(settings,{AUTH_REALTIME_TOKEN:'test-token'}),{CLOUDFLARE_REALTIME_API_TOKEN:'test-token'});
 assert.ok(!JSON.stringify(settings).includes('test-token'));
});
test('unconfigured realtime gains no ambient or unrelated credentials',()=>{
 assert.deepEqual(bindProviderSecrets(providerSettings({}),{AUTH_REALTIME_TOKEN:'test-token',CLOUDFLARE_REALTIME_API_TOKEN:'ambient-token'}),{});
 assert.throws(()=>bindProviderSecrets(providerSettings(configuration()),{}),/^Error: provider_secret_required$/);
 assert.throws(()=>bindProviderSecrets(providerSettings(configuration()),{AUTH_REALTIME_TOKEN:' '}),/^Error: provider_secret_required$/);
});
test('realtime rejects unknown fields, endpoints, providers and raw token bindings',()=>{
 for(const patch of [{provider:'other'},{appId:''},{appId:'https://other.example'},{apiTokenEnv:'CLOUDFLARE_REALTIME_API_TOKEN'},{apiToken:'raw-value'},{endpoint:'https://other.example'}]){
  assert.throws(()=>providerSettings({realtime:{...configuration().realtime,...patch}}),/^Error: invalid_server_config$/);
 }
});
