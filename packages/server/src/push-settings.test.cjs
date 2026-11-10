'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {providerSettings,bindProviderSecrets}=require('./provider-settings.cjs');
const configuration=()=>({push:{apns:{keyId:'ABCDEFGHIJ',teamId:'0123456789',bundleId:'ai.example.mobile',keyEnv:'AUTH_APNS_KEY',sandbox:false}}});
const key=()=>crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'pem',type:'pkcs8'}).toString();
test('explicit APNs configuration binds the private key and production topic',()=>{
 const settings=providerSettings(configuration()),pem=key();
 assert.deepEqual(settings.vars,{APNS_KEY_ID:'ABCDEFGHIJ',APNS_TEAM_ID:'0123456789',APPLE_BUNDLE_ID:'ai.example.mobile',APNS_USE_SANDBOX:'false'});
 assert.deepEqual(settings.secretNames,['AUTH_APNS_KEY']);
 assert.deepEqual(bindProviderSecrets(settings,{AUTH_APNS_KEY:pem}),{APNS_KEY:pem});
 assert.ok(!JSON.stringify(settings).includes(pem));
});
test('sandbox is explicit and unconfigured servers do not gain push bindings',()=>{
 const source=configuration();source.push.apns.sandbox=true;
 assert.equal(providerSettings(source).vars.APNS_USE_SANDBOX,'true');
 assert.deepEqual(bindProviderSecrets(providerSettings({}),{AUTH_APNS_KEY:key()}),{});
});
test('missing, malformed, and wrong-curve signing keys fail without disclosure',()=>{
 const settings=providerSettings(configuration());
 assert.throws(()=>bindProviderSecrets(settings,{}),/provider_secret_required/);
 for(const pem of ['private-value-withheld',crypto.generateKeyPairSync('ec',{namedCurve:'secp384r1'}).privateKey.export({format:'pem',type:'pkcs8'}).toString()])assert.throws(()=>bindProviderSecrets(settings,{AUTH_APNS_KEY:pem}),/^Error: invalid_apns_key$/);
});
test('invalid or ambiguous configuration is rejected',()=>{
 const cases=[s=>{s.push.apns.sandbox='false'},s=>{s.push.apns.keyEnv='APNS_KEY'},s=>{s.push.apns.keyId='bad'},s=>{s.push.apns.extra='value'},s=>{s.push.extra={}},s=>{s.builtinAuth={apple:{clientId:'ai.example.web',bundleId:'ai.other.mobile',teamId:'0123456789'}}}];
 for(const change of cases){const source=configuration();change(source);assert.throws(()=>providerSettings(source),/invalid_server_config/);}
});
