'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {configurationVariables}=require('./production-evidence.cjs');
test('accepts all committed Worker configurations including the JSON device port map',()=>{
 for(const name of ['wrangler.toml','wrangler-notification.toml','wrangler-subdomain-proxy.toml','wrangler-third-party-api.toml']){
  const value=configurationVariables(fs.readFileSync(path.join(__dirname,'../..',name),'utf8'));
  assert.ok([...value.variableNames].every(key=>/^[A-Z_][A-Z0-9_]*$/.test(key)),name);
 }
});
test('nested device keys do not become plaintext Worker bindings or shadow secrets',()=>{
 const {variableNames,apnsBundleConfigured}=configurationVariables('[vars]\nENVIRONMENT = "production"\n[vars.AGLIT_PRIVATE_DEVICE_PORTS]\n"ed5ce346-9c24-4142-9b38-37b30cf205fe" = 57418\n"SESSION_HMAC_SECRET" = 49118\n[vars.PUBLIC_API_HTTP_CONFIG]\nAPPLE_BUNDLE_ID = "ai.aglit.mobile"\n');
 assert.deepEqual([...variableNames].sort(),['AGLIT_PRIVATE_DEVICE_PORTS','ENVIRONMENT','PUBLIC_API_HTTP_CONFIG']);
 assert.equal(apnsBundleConfigured,true);
});
test('still rejects alternate binding spellings, secret files and unsafe configuration',()=>{
 for(const text of [
  '"SECRET" = "value"',
  '[vars]\n"SECRET" = "value"',
  '[vars.PUBLIC_API_HTTP_CONFIG]\n"SECRET" = "value"',
  'vars.SECRET = "value"',
  'secrets_file = "private.env"',
  'secrets-file = "private.env"',
  '["vars"."SECRET"]\nvalue = "value"',
  '[[vars.AGLIT_PRIVATE_DEVICE_PORTS]]\nvalue = "value"',
  '[unsafe]\nvalue = "value"',
 ])assert.throws(()=>configurationVariables(text),/production evidence is incomplete/);
});
