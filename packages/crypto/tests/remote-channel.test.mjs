import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { bindRemoteResponse, unwrapRemoteResponse, createRemoteFrameEncoder, createRemoteFrameDecoder, createAuthenticatedRemoteChannel } from '../src/remote-channel-binding.ts';
const requestNonce = 'nonce-synthetic-123456';
const response = {channel:'http',direction:'response',requestNonce,httpStatus:200};
test('single response authenticates its request, direction and protocol',()=>{
 const frame=bindRemoteResponse({value:'synthetic'},requestNonce);
 assert.deepEqual(unwrapRemoteResponse(frame,requestNonce),{value:'synthetic'});
 for(const changed of [{requestNonce:'different-12345678'},{direction:'request'},{channel:'voice'},{sequence:1},{done:true},{_aglitFrame:1},{httpStatus:201}]) {
  assert.throws(()=>unwrapRemoteResponse({...frame,...changed},requestNonce));
 }
 assert.throws(()=>unwrapRemoteResponse({value:'unbound'},requestNonce));
});
test('stream rejects duplicate, reordered, truncated and post-terminal records and never recovers after failure',()=>{
 const encode=createRemoteFrameEncoder(response); const frames=[encode.encode('one'),encode.encode('two'),encode.close()];
 const good=createRemoteFrameDecoder(response); assert.equal(good.accept(frames[0]).payload,'one');
 assert.equal(good.accept(frames[1]).payload,'two'); assert.equal(good.accept(frames[2]).done,true);good.assertComplete();
 assert.throws(()=>good.accept(frames[2]));assert.throws(()=>encode.encode('after close'));
 for(const first of [frames[1],frames[2]]) { const reader=createRemoteFrameDecoder(response); assert.throws(()=>reader.accept(first));assert.throws(()=>reader.accept(frames[0])); }
 const duplicate=createRemoteFrameDecoder(response);duplicate.accept(frames[0]);assert.throws(()=>duplicate.accept(frames[0]));
 const truncated=createRemoteFrameDecoder(response);truncated.accept(frames[0]);assert.throws(()=>truncated.assertComplete());
});
test('shared authenticated channel supports immutable opaque providers, serializes frames, fails closed on AEAD or reflection',async()=>{
 const key=randomBytes(32);
 const provider={encrypt:async value=>{const iv=randomBytes(12);const cipher=createCipheriv('aes-256-gcm',key,iv);const data=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),data]);},
 decrypt:async bytes=>{const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));decipher.setAuthTag(bytes.subarray(12,28));return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString());}};
 const settings={verifiedIdentityFingerprint:'a'.repeat(64),channel:'voice',requestNonce,crypto:provider};
 assert.throws(()=>createAuthenticatedRemoteChannel({...settings,verifiedIdentityFingerprint:'',role:'initiator'}));
 const client=createAuthenticatedRemoteChannel({...settings,role:'initiator'}); const server=createAuthenticatedRemoteChannel({...settings,role:'responder'});
 const [first,second,end]=await Promise.all([client.seal({audio:'one'}),client.seal({audio:'two'}),client.closeSend()]);
 assert.deepEqual((await server.open(first)).payload,{audio:'one'});assert.deepEqual((await server.open(second)).payload,{audio:'two'});await server.open(end);server.assertReceiveComplete();
 await assert.rejects(()=>client.open(first)); // Reflected request must never be accepted as a response.
 await assert.rejects(()=>client.seal('failure is terminal'));
 const bad=createAuthenticatedRemoteChannel({...settings,role:'initiator'});const reply=await server.seal('reply');reply[30]^=1;await assert.rejects(()=>bad.open(reply));await assert.rejects(async()=>bad.open(await server.seal('valid but channel failed')));
});
