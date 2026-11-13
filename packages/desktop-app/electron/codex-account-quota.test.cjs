const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {transformSync}=require('esbuild');
function fixture() {
 let now=1000,calls=0,payload={rate_limit:{allowed:true,limit_reached:false,primary_window:{used_percent:50},secondary_window:{used_percent:20}}};
 const module={exports:{}};
 vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname,'codex-account-quota.ts'),'utf8'),{loader:'ts',format:'cjs'}).code,
  {module,exports:module.exports,require,Buffer,AbortSignal,Date:{now:()=>now},fetch:async()=>{calls++;return new Response(JSON.stringify(payload));}});
 const binding={ownerId:'owner',accountId:'account',apiKey:'fixture',upstreamAccountId:'upstream'};
 return {...module.exports,binding,advance:ms=>now+=ms,set:value=>payload=value,calls:()=>calls,read:()=>module.exports.codexAccountQuotaAvailable(binding,async()=>{})};
}
test('quota exhaustion remains excluded after reset time and token refresh until positive status',async()=>{
 const f=fixture(); assert.equal(await f.read(),true);
 f.invalidateCodexAccountQuota('owner','account'); assert.equal(await f.read(),false); assert.equal(f.calls(),1);
 f.advance(61000); f.binding.apiKey='refreshed';
 f.set({rate_limit:{allowed:false,limit_reached:true,primary_window:{used_percent:100}}});
 assert.equal(await f.read(),false); assert.equal(f.calls(),2);
 f.advance(61000); f.set({rate_limit:{allowed:true,limit_reached:false,primary_window:{used_percent:10}}});
 assert.equal(await f.read(),true); assert.equal(f.calls(),3);
});
test('unknown and contradictory quota stay unavailable; status reads coalesce',async()=>{
 const f=fixture(); f.set({}); assert.deepEqual(await Promise.all([f.read(),f.read()]),[false,false]); assert.equal(f.calls(),1);
 f.advance(61000); f.set({rate_limit:{allowed:true,limit_reached:false,primary_window:{used_percent:100}}}); assert.equal(await f.read(),false);
});
test('owner revocation and concurrent invalidation cannot admit an old positive result',async()=>{
 const f=fixture(); let authorized=true;
 const pending=f.codexAccountQuotaAvailable(f.binding,async()=>{if(!authorized)throw Error('revoked')});
 await Promise.resolve(); f.invalidateCodexAccountQuota('owner','account'); assert.equal(await pending,false);
 authorized=false; await assert.rejects(f.codexAccountQuotaAvailable(f.binding,async()=>{if(!authorized)throw Error('revoked')}),/revoked/);
});
