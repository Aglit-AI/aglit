const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),esbuild=require('esbuild');
const file=path.join(__dirname,'customer-controller-accounts.ts');
function mount(assertOwner){
 let borrowed=0,opened=0,keyStores=0;const records=[{id:'fixture-account',provider:'codex',models:['fixture-model']}];
 const vault={list:()=>records};
 const module={exports:{}};
 vm.runInNewContext(esbuild.transformSync(fs.readFileSync(file,'utf8'),{loader:'ts',format:'cjs'}).code,{
  module,exports:module.exports,Buffer,console,process:{platform:'darwin',getuid:()=>501,resourcesPath:'/fixture/resources'},
  require(name){
   if(name==='node:path')return path;
   if(name==='node:crypto')return require(name);
   if(name==='node:fs')return {existsSync:()=>false};
   if(name==='electron')return {app:{getPath:()=>'/fixture/profile',isReady:()=>true}};
   if(name.endsWith('/customer-local-os-owner'))return {createCustomerLocalOsOwner:()=>async()=>({kind:'customer-local-os-v1',uid:501,installationId:'fixture-installation'})};
   if(name.endsWith('/local-account-key-store'))return {LocalAccountKeyStore:class{constructor(){keyStores++;throw Error('A second protected key must not be created');}}};
   if(name.endsWith('/customer-mac-store-runtime'))return {isCustomerMacStoreRuntime:()=>false};
   return {};
  },
 });
 const api=module.exports.mountCustomerControllerAccounts(assertOwner,{borrowedVault:()=>{borrowed++;return vault},oauthWindow:()=>{opened++;return null}});
 return {api,records,counts:()=>({borrowed,opened,keyStores})};
}
test('native account composition retains one existing protected vault without creating a key or opening login',async()=>{
 const f=mount(()=>{});
 assert.equal(f.api.list('fixture-owner'),f.records);
 assert.equal(f.api.list('fixture-owner'),f.records);
 assert.deepEqual(f.counts(),{borrowed:1,opened:0,keyStores:0});
 await f.api.dispose();
 assert.throws(()=>f.api.list('fixture-owner'),/unavailable/);
 assert.deepEqual(f.counts(),{borrowed:1,opened:0,keyStores:0});
});
test('revoked native owner cannot acquire the borrowed vault',()=>{
 const f=mount(()=>{throw Error('Original owner revoked');});
 assert.throws(()=>f.api.list('fixture-owner'),/Original owner revoked/);
 assert.deepEqual(f.counts(),{borrowed:0,opened:0,keyStores:0});
});
