import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestRemoteModel } from './remote-model-connection-client';
import { selectRemoteSecurityChallenge } from '../../../../electron/remote-security-challenge-selection';

test('passive model discovery cannot create or repeat approval dialogs', async () => {
  const original = globalThis.fetch;
  let bootstrapCalls = 0;
  globalThis.fetch = async () => {
    bootstrapCalls++;
    return new Response(JSON.stringify({requiresTwoFactor:true,challenge:{challengeId:'challenge-1'}}),{headers:{'content-type':'application/json'}});
  };
  const deps = { endpoint:{id:'remote:fixture',device_id:'fixture',name:'Fixture',identity_fingerprint:'a'.repeat(64)},
    origin:'https://fixture.invalid',identity:async()=>({ownerId:'fixture-owner',email:'owner@example.invalid',token:'fixture-token',sessionId:'fixture-session'}),
    assertDevice:async()=>{} };
  try {
    for(let i=0;i<20;i++)await assert.rejects(requestRemoteModel(deps,'catalog',{}), {code:'MODEL_AUTHENTICATION_REQUIRED'});
    assert.equal(bootstrapCalls,0);
    // Explicit connect may ask once. Repeated background discovery and foreground
    // retries preserve that pending challenge without generating another code.
    await assert.rejects(requestRemoteModel(deps,'catalog',{},undefined,{}), {code:'MODEL_AUTHENTICATION_REQUIRED',challengeId:'challenge-1'});
    assert.equal(bootstrapCalls,1);
    for(let i=0;i<20;i++) {
      await assert.rejects(requestRemoteModel(deps,'catalog',{}), {code:'MODEL_AUTHENTICATION_REQUIRED',challengeId:'challenge-1'});
      await assert.rejects(requestRemoteModel(deps,'responses',{model:'fixture'}), {code:'MODEL_AUTHENTICATION_REQUIRED',challengeId:'challenge-1'});
    }
    assert.equal(bootstrapCalls,1);
    // Submitting the code remains an explicit authentication attempt.
    await assert.rejects(requestRemoteModel(deps,'catalog',{},undefined,{challenge_id:'challenge-1',code:'123456'}));
    assert.equal(bootstrapCalls,2);
  } finally { globalThis.fetch=original; }
});

test('incoming requests cannot replace the code already displayed', () => {
  const old = {challengeId:'old'}, fresh = {challengeId:'fresh'}, hidden = new Set<string>();
  assert.equal(selectRemoteSecurityChallenge([fresh,old],old,hidden),old);
  assert.equal(selectRemoteSecurityChallenge([fresh],old,hidden),fresh);
  hidden.add('fresh');assert.equal(selectRemoteSecurityChallenge([fresh],undefined,hidden),undefined);
});
