import { createECDH, createPublicKey, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { verifyDeviceIdentityProof } from '@aglit-ai/crypto/device-identity';
import { prepareEncryptedRemoteSessionRequest, deriveRemoteSessionAesKeyFromEcdh, decryptRemoteSessionPayload, isRemoteSessionEncryptedPayload } from '@aglit-ai/crypto/remote-session-crypto';
import { decodeRemoteHttpResponse } from '@aglit-ai/crypto/remote-http-channel';
import { buildRuntimeApiPath } from '@aglit-ai/types/generated/runtime-api-types';
import type { RegisteredModelEndpoint } from '@aglit-ai/runtime-api/node/providers/model-connection-store';

export class RemoteModelAuthenticationRequired extends Error {
  readonly code = 'MODEL_AUTHENTICATION_REQUIRED';
  constructor(readonly challengeId?: string, readonly consoleUrl?: string) { super('Complete existing Remote Access authentication for this model endpoint'); }
}
type ClientSession = {
  clientId: string; ecdh: ReturnType<typeof createECDH>; encryptionPublicKey: string;
  signing: ReturnType<typeof generateKeyPairSync>; signingPublicKey: string;
  auth?: { sessionToken: string; serverEncryptionPublicKey: string };
  pending?: Promise<void>; usedAt: number;
  challenge?: RemoteModelAuthenticationRequired;
};
// Native process memory only. No provider credentials or viewer private keys are
// written to the model registry. A source OAuth session change drops old clients.
const clients = new Map<string, ClientSession>();
let currentScope: string | undefined;
/** Uses the existing viewer bootstrap, device identity proof, request signing,
 * AES-GCM and response-frame decoder. No plaintext success or TOFU fallback. */
export async function requestRemoteModel(deps: {
  endpoint: RegisteredModelEndpoint; origin: string; consoleOrigin?: string;
  identity(): Promise<{ ownerId: string; email: string; token: string; sessionId?: string }>;
  assertDevice(deviceId: string): Promise<void>;
}, path: 'catalog' | 'credentials' | 'responses', body: unknown, signal?: AbortSignal, authentication?: { challenge_id?: string; code?: string }): Promise<Response> {
  const owner = await deps.identity(); await deps.assertDevice(deps.endpoint.device_id);
  const original = new URL(deps.origin);
  if (original.protocol !== 'https:' && !(process.env.NODE_ENV === 'development' && original.protocol === 'http:' && original.hostname === '127.0.0.1')) throw Error('Secure Aglit origin required');
  const url = (route: string) => { const result = new URL('/remote-access/api' + route, original.origin); result.searchParams.set('deviceId', deps.endpoint.device_id); return result; };
  const consoleUrl = new URL('/employees/' + encodeURIComponent(deps.endpoint.device_id), deps.consoleOrigin ?? original.origin).href;
  const scope = JSON.stringify([owner.ownerId,owner.email,owner.sessionId ?? '']);
  if (currentScope !== scope) { clients.clear(); currentScope = scope; }
  const cacheKey = JSON.stringify([original.origin,deps.endpoint.device_id,deps.endpoint.identity_fingerprint]);
  let client = clients.get(cacheKey);
  if (client && Date.now()-client.usedAt > 12*60*60*1000) { clients.delete(cacheKey); client=undefined; }
  // Lists/settings poll this path. Discovery must never start a security-code
  // challenge. Only explicit registration or a foreground response may connect.
  if (!client?.auth && path === 'catalog' && !authentication)
    throw new RemoteModelAuthenticationRequired(client?.challenge?.challengeId, consoleUrl);
  if (!client) {
    const ecdh = createECDH('prime256v1'), raw = ecdh.generateKeys();
    const encryptionPublicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1,33).toString('base64url'), y: raw.subarray(33).toString('base64url') } }).export({type:'spki',format:'der'}).toString('base64');
    const signing = generateKeyPairSync('ed25519');
    client = { ecdh, encryptionPublicKey, signing, signingPublicKey: signing.publicKey.export({type:'spki',format:'der'}).toString('base64'), clientId: randomUUID(),usedAt:Date.now() };
    if (clients.size >= 32) clients.delete(clients.keys().next().value!);
    clients.set(cacheKey,client);
  }
  client.usedAt=Date.now();
  const held = client;
  const { ecdh, encryptionPublicKey, signing, signingPublicKey } = held;
  const lifetime = signal ? AbortSignal.any([signal, AbortSignal.timeout(300000)]) : AbortSignal.timeout(300000);
  if (!held.auth) {
    if (held.challenge && !authentication) throw held.challenge;
    held.pending ??= (async () => {
      const bootstrap = await fetch(url('/auth'), { method: 'POST', redirect: 'error', signal: AbortSignal.any([lifetime,AbortSignal.timeout(15000)]),
        headers: { authorization:'Bearer '+owner.token,'content-type':'application/json','x-aglit-user-email':owner.email },
        body: JSON.stringify({cryptoEnabled:true,clientInstanceId:held.clientId,signingPublicKey,signingKeyAlgorithm:'Ed25519',encryptionPublicKey,encryptionKeyAlgorithm:'ECDH-P256',
          ...(authentication?.challenge_id ? { challengeId:authentication.challenge_id,code:authentication.code } : {})}) });
      if (!bootstrap.ok || Number(bootstrap.headers.get('content-length') ?? 0)>65536) { await bootstrap.body?.cancel(); throw Error('Model endpoint authentication denied'); }
      const reader=bootstrap.body?.getReader(); if(!reader)throw Error('Invalid model authentication response');
      const chunks:Uint8Array[]=[];let size=0;
      try { for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>65536)throw Error('Invalid model authentication response');chunks.push(next.value)} }
      finally {await reader.cancel().catch(()=>undefined);reader.releaseLock()}
      const text=Buffer.concat(chunks).toString('utf8');
      const auth=JSON.parse(text),sessionId=auth.remoteSessionId??auth.sessionId;
      if(auth.requiresTwoFactor===true) {
        const challengeId = typeof auth.challenge?.challengeId==='string' ? auth.challenge.challengeId : typeof auth.challenge?.id==='string' ? auth.challenge.id : undefined;
        held.challenge = new RemoteModelAuthenticationRequired(challengeId, consoleUrl);
        throw held.challenge;
      }
      if(auth.authenticated!==true||typeof sessionId!=='string'||typeof auth.sessionToken!=='string'||typeof auth.serverEncryptionPublicKey!=='string')
        throw Error('Model endpoint authentication denied');
      await verifyDeviceIdentityProof(auth.deviceIdentityProof,{deviceId:deps.endpoint.device_id,authenticatedEmail:owner.email,sessionId,sessionToken:auth.sessionToken,
        clientEncryptionPublicKey:encryptionPublicKey,clientSigningPublicKey:signingPublicKey,serverEncryptionPublicKey:auth.serverEncryptionPublicKey},deps.endpoint.identity_fingerprint);
      held.auth={sessionToken:auth.sessionToken,serverEncryptionPublicKey:auth.serverEncryptionPublicKey};
      held.challenge=undefined;
    })().finally(()=>{held.pending=undefined});
    await held.pending;
  }
  const auth=held.auth!;
  const current = await deps.identity(); if (current.ownerId !== owner.ownerId || current.email !== owner.email || current.token !== owner.token) throw Error('Model account changed');
  const target = url(buildRuntimeApiPath(path === 'catalog' ? 'getModelEndpointCatalog' : path === 'credentials' ? 'getModelEndpointCredential' : 'proxyModelResponses', {}));
  const encryption = { privateKeyBase64: Buffer.from(ecdh.getPrivateKey().toString('hex').padStart(64, '0'), 'hex').toString('base64'), serverPublicKeyBase64: auth.serverEncryptionPublicKey };
  const prepared = prepareEncryptedRemoteSessionRequest(body, {
    encryption, signing: { privateKeyBase64: signing.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), algorithm: 'Ed25519' },
    bearerToken: owner.token, remoteSessionToken: auth.sessionToken, requestContext: { method: 'POST', path: target.pathname + target.search },
    headers: { 'x-aglit-user-email': owner.email, 'x-aglit-client-instance': held.clientId }, randomBytes: n => new Uint8Array(randomBytes(n)), generateNonce: randomUUID,
    signRequest: ({ dataToSign }) => sign(null, Buffer.from(dataToSign), signing.privateKey).toString('base64'),
  });
  const response = await fetch(target, { method: 'POST', redirect: 'error', signal: lifetime,
    headers: { ...prepared.headers, 'content-type': 'application/json',
      accept: path === 'responses' && (body as { stream?: boolean })?.stream === true ? 'text/event-stream' : 'application/json' }, body: JSON.stringify(prepared.jsonBody) });
  if (response.status===401) { held.auth=undefined; await response.body?.cancel(); throw Error('Model endpoint session expired; reconnect the endpoint'); }
  const key = deriveRemoteSessionAesKeyFromEcdh(encryption);
  return decodeRemoteHttpResponse(response, { requestNonce: prepared.headers['x-aglit-request-nonce'], isEnvelope: isRemoteSessionEncryptedPayload,
    decrypt: envelope => decryptRemoteSessionPayload(key, envelope) });
}
