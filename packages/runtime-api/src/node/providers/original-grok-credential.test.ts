import {test} from 'node:test';import assert from 'node:assert/strict';
import {createOriginalGrokCredentialReader} from './original-grok-credential';
const token=(exp:number,sub='same')=>'fixture.'+Buffer.from(JSON.stringify({exp,sub,iss:'https://auth.x.ai'})).toString('base64url')+'.fixture';
function fixture({fresh=false,revoke=false,foreign=false,reject=false}={}) {
 const key='https://auth.x.ai::fixture';let calls=0,rotations=0,owner=true;
 let stored=Buffer.from(JSON.stringify({[key]:{key:token(Date.now()/1000+(fresh?3600:-1)),refresh_token:'fixture-refresh',oidc_issuer:'https://auth.x.ai',oidc_client_id:'b1a00492-073a-47ea-816f-4c329264a828'},other:{preserved:true}}));
 const read=createOriginalGrokCredentialReader({record:key,assertOwner:async()=>{if(!owner)throw Error('revoked')},read:async()=>Buffer.from(stored),
 rotate:async(expected,replacement)=>{assert.ok(stored.equals(expected));rotations++;stored=Buffer.from(replacement)},
 fetch:async(url,options)=>{calls++;assert.equal(url,'https://auth.x.ai/oauth2/token');assert.equal(options?.redirect,'error');if(revoke)owner=false;
  return Response.json(reject?{error:'fixture'}:{access_token:token(Date.now()/1000+3600,foreign?'foreign':'same'),refresh_token:'fixture-rotated'},{status:reject?401:200});}});
 return {read,stats:()=>({calls,rotations}),stored:()=>JSON.parse(stored.toString())};
}
test('fresh original account needs no token request or write',async()=>{const f=fixture({fresh:true});(await f.read()).fill(0);assert.deepEqual(f.stats(),{calls:0,rotations:0});});
test('expired concurrent reads refresh once and retain other original account records',async()=>{const f=fixture();const values=await Promise.all([f.read(),f.read(),f.read()]);assert.deepEqual(f.stats(),{calls:1,rotations:1});assert.deepEqual(f.stored().other,{preserved:true});assert.ok(values.every(v=>v.equals(values[0])));values[0].fill(0);assert.ok(values[1].some(v=>v!==0));values.forEach(v=>v.fill(0));});
test('revocation, foreign identity and rejected refresh never rotate credentials',async()=>{for(const options of [{revoke:true},{foreign:true},{reject:true}]){const f=fixture(options);await assert.rejects(f.read());assert.equal(f.stats().rotations,0);}});
