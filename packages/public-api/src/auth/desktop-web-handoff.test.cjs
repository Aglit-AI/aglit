'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-web-security-')),file=path.join(directory,'handoff.cjs');
require('esbuild').buildSync({entryPoints:[path.join(__dirname,'desktop-web-handoff.ts')],bundle:true,platform:'node',format:'cjs',outfile:file,logLevel:'silent'});
const api=require(file);
test.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
class Store {
  rows=new Map(); sequence=0;
  async put(key,value,options={}) {
    const previous=this.rows.get(key);
    if(options.onlyIf?.etagMatches && previous?.etag!==options.onlyIf.etagMatches)return null;
    const row={value,etag:String(++this.sequence)};this.rows.set(key,row);return {etag:row.etag};
  }
  async get(key){const row=this.rows.get(key);return row?{etag:row.etag,size:Buffer.byteLength(row.value),json:async()=>JSON.parse(row.value)}:null;}
  async delete(key){this.rows.delete(key);}
}
const pair=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const origin='https://dev.aglit.ai';
const envelope=()=>({deviceId:'test-device',ciphertext:crypto.randomBytes(100).toString('base64url'),iv:crypto.randomBytes(12).toString('base64url'),expiresAt:Date.now()+60000});
const scope={origin,ownerId:'owner',sourceSessionId:'opaque-session-id',sourceExpiresAt:Date.now()+300000,email:'owner@example.test',identityFingerprint:'a'.repeat(64)};
test('device signature binds exact environment, destination, ciphertext and expiry',()=>{
 const value=envelope(),signature=crypto.sign('RSA-SHA256',Buffer.from(api.webHandoffData(origin,value)),pair.privateKey).toString('base64');
 const input={...value,signature},pub=pair.publicKey.export({type:'spki',format:'pem'});
 assert.deepEqual(api.validateWebHandoff(input,origin,pub),value);
 for(const changed of [{...input,deviceId:'other'},{...input,ciphertext:crypto.randomBytes(100).toString('base64url')},{...input,expiresAt:Date.now()-1},{...input,expiresAt:Date.now()+130000},{...input,extra:true}])
  assert.throws(()=>api.validateWebHandoff(changed,origin,pub));
 assert.throws(()=>api.validateWebHandoff(input,'https://staging.aglit.ai',pub));
});
test('simultaneous redemption has exactly one winner and leaves no payload',async()=>{
 const store=new Store(),value=envelope(),ticket=await api.issueWebHandoff(store,value,scope);
 const attempts=await Promise.allSettled(Array.from({length:12},()=>api.redeemWebHandoff(store,ticket,origin,async()=>true)));
 assert.equal(attempts.filter(v=>v.status==='fulfilled').length,1);
 assert.deepEqual(attempts.find(v=>v.status==='fulfilled').value,value);
 assert.equal(store.rows.size,0);
 await assert.rejects(api.redeemWebHandoff(store,ticket,origin,async()=>true));
});
test('wrong environment, expired ticket and revoked account/device cannot redeem',async()=>{
 const store=new Store(),value=envelope(),ticket=await api.issueWebHandoff(store,value,scope);
 await assert.rejects(api.redeemWebHandoff(store,ticket,'https://staging.aglit.ai',async()=>true));
 await assert.rejects(api.redeemWebHandoff(store,ticket,origin,async()=>false));
 await assert.rejects(api.redeemWebHandoff(store,ticket,origin,async()=>true,value.expiresAt));
 assert.equal(store.rows.size,1);
 await api.cancelWebHandoff(store,ticket,'owner');
 assert.equal(store.rows.size,0);
});
test('only original owner may cancel and cancellation races cannot replay',async()=>{
 const store=new Store(),ticket=await api.issueWebHandoff(store,envelope(),scope);
 await assert.rejects(api.cancelWebHandoff(store,ticket,'other-owner'));
 await Promise.allSettled([api.cancelWebHandoff(store,ticket,'owner'),api.redeemWebHandoff(store,ticket,origin,async()=>true)]);
 assert.equal(store.rows.size,0);
 await assert.rejects(api.redeemWebHandoff(store,ticket,origin,async()=>true));
});
