'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const identity = require('./server-tsidp.cjs');
test('managed identity retains a stable private hostname without accepting symlink state', t => {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-identity-test-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const first=identity.configuration(root), second=identity.configuration(root);
 assert.deepEqual(first,second);assert.match(first.hostname,/^aglit-auth-[a-f0-9]{12}$/);
 assert.equal(fs.statSync(path.join(root,'instance.json')).mode&0o777,0o600);
 fs.symlinkSync(root,path.join(root,'link'));
 assert.throws(()=>identity.configuration(path.join(root,'link')),/owner-only directory/);
});
test('issuer validation accepts only an exact private HTTPS tailnet origin',()=>{
 assert.equal(identity.validateIssuer('https://aglit-auth.tail1234.ts.net'),'https://aglit-auth.tail1234.ts.net');
 for(const issuer of ['http://aglit-auth.tail1234.ts.net','https://aglit-auth.tail1234.ts.net/path','https://allen@aglit.ai','https://example.com','https://aglit-auth.tail1234.ts.net?x=1'])
  assert.throws(()=>identity.validateIssuer(issuer));
});
test('registration never sends credentials to a discovery-selected foreign origin',async t=>{
 const original=global.fetch;let calls=0;
 global.fetch=async()=>{calls++;return {ok:true,json:async()=>({issuer:'https://idp.tail1234.ts.net',registration_endpoint:'https://attacker.example/register'})};};
 t.after(()=>global.fetch=original);
 await assert.rejects(identity.registerClient('https://idp.tail1234.ts.net','https://aglit.example/auth/providers/work/callback'),/origin did not match/);
 assert.equal(calls,1);
});
test('an uncertain registration POST is never automatically repeated',async t=>{
 const original=global.fetch;let posts=0;
 global.fetch=async(url,options)=>{
  if(!options?.method)return {ok:true,json:async()=>({issuer:'https://idp.tail1234.ts.net',registration_endpoint:'https://idp.tail1234.ts.net/register'})};
  posts++;throw Error('connection interrupted');
 };
 t.after(()=>global.fetch=original);
 await assert.rejects(identity.registerClient('https://idp.tail1234.ts.net','https://aglit.example/auth/providers/work/callback'),/connection interrupted/);
 assert.equal(posts,1);
});
test('registration fails clearly when the tailnet administrator has not admitted the operator',async t=>{
 const original=global.fetch;
 global.fetch=async(url,options)=>options?.method?{ok:false,status:403}:{ok:true,json:async()=>({issuer:'https://idp.tail1234.ts.net',registration_endpoint:'https://idp.tail1234.ts.net/register'})};
 t.after(()=>global.fetch=original);
 await assert.rejects(identity.registerClient('https://idp.tail1234.ts.net','https://aglit.example/auth/providers/work/callback'),{code:'TSIDP_REGISTRATION_DENIED',message:/administrator must allow/});
});
