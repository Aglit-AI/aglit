import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { PathManager } from '../../utils/path-manager';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import { createECDH, createPublicKey, type KeyObject, randomBytes, randomUUID, sign } from 'node:crypto';
import { verifyDeviceIdentityProof } from '@aglit-ai/crypto/device-identity';
import { startDevicePairingClient, verifyDevicePairingConfirmation } from '@aglit-ai/crypto/remote-device-pairing';
import { prepareEncryptedRemoteSessionRequest, prepareSignedRemoteSessionRequest, deriveRemoteSessionAesKeyFromEcdh, decryptRemoteSessionPayload, isRemoteSessionEncryptedPayload } from '@aglit-ai/crypto/remote-session-crypto';
import { decodeRemoteHttpResponse } from '@aglit-ai/crypto/remote-http-channel';
import { openRemoteBootstrapEnvelope } from '@aglit-ai/crypto/remote-bootstrap-envelope';
import type { RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { buildRuntimeApiPath } from '@aglit-ai/types/generated/runtime-api-types';
import type { RegisteredModelEndpoint } from '@aglit-ai/runtime-api/node/providers/model-connection-store';
import { remoteRequestProofData } from '@aglit-ai/crypto/request-proof';
import WebSocket, { createWebSocketStream } from 'ws';

export class RemoteModelAuthenticationRequired extends Error {
  readonly code = 'MODEL_AUTHENTICATION_REQUIRED';
  constructor(readonly challengeId?: string, readonly consoleUrl?: string) { super('Complete existing private-device authentication'); }
}
type ClientSession = {
  clientId: string; ecdh: ReturnType<typeof createECDH>; encryptionPublicKey: string;
  signing: { privateKey: KeyObject; publicKey: KeyObject }; signingPublicKey: string;
  auth?: { sessionToken: string; serverEncryptionPublicKey: string };
  pending?: Promise<void>; usedAt: number;
  challenge?: RemoteModelAuthenticationRequired;
  challengeExpiresAt?: number;
};
// A remote challenge has a bounded lifetime; an expired code must not pin this client forever.
function remoteChallengeExpiry(expiresAt: unknown, now = Date.now()): number {
  const fallback = now + 5 * 60 * 1000;
  const parsed = typeof expiresAt === 'string' ? Date.parse(expiresAt) : NaN;
  return Number.isFinite(parsed) ? Math.min(fallback, Math.max(now + 1000, parsed)) : fallback;
}
// Native process memory only. No provider credentials or viewer private keys are
// written to the model registry. A source OAuth session change drops old clients.
const clients = new Map<string, ClientSession>();
let currentScope: string | undefined;
/** Uses the existing viewer bootstrap, device identity proof, request signing,
 * AES-GCM and response-frame decoder. No plaintext success or TOFU fallback. */
export async function requestPrivateDevice(deps: {
  endpoint: Pick<RegisteredModelEndpoint, 'device_id' | 'identity_fingerprint'>; origin: string; consoleOrigin?: string;
  identity(): Promise<{ ownerId: string; email: string; token: string; sessionId?: string }>;
  assertDevice(deviceId: string): Promise<void>;
  enrollment?(client: { clientInstanceId: string; signingPublicKey: string; encryptionPublicKey: string }): Promise<RemoteClientEnrollment | null>;
  routeParameters?: { employeeId: string; workspaceId?: string };
}, operation: 'getModelEndpointCatalog' | 'getModelEndpointCredential' | 'proxyModelResponses' | 'openSshTunnel' | 'closeSshTunnel' | 'exchangeFolderSync' | 'listAgents' | 'executeAgentTool', body: unknown, signal?: AbortSignal, authentication?: { challenge_id?: string; code?: string }): Promise<Response> {
  let route: string;
  if (operation === 'exchangeFolderSync' || operation === 'executeAgentTool') {
    const employeeId = deps.routeParameters?.employeeId;
    if (!employeeId?.trim()) throw Error('Explicit employee required for the private device operation');
    route = buildRuntimeApiPath(operation, { employeeId });
  } else {
    route = buildRuntimeApiPath(operation, {});
  }
  const owner = await deps.identity(); await deps.assertDevice(deps.endpoint.device_id);
  const deviceIdentity = await readRemoteDeviceIdentity(PathManager.getUserDataPath());
  const original = new URL(deps.origin);
  if (original.protocol !== 'https:' && !(process.env.NODE_ENV === 'development' && original.protocol === 'http:' && original.hostname === '127.0.0.1')) throw Error('Secure Aglit origin required');
  const url = (route: string) => { const result = new URL('/remote-access/api' + route, original.origin); result.searchParams.set('deviceId', deps.endpoint.device_id); return result; };
  const consoleUrl = new URL('/devices/' + encodeURIComponent(deps.endpoint.device_id), deps.consoleOrigin ?? original.origin).href;
  const scope = JSON.stringify([owner.ownerId,owner.email,owner.sessionId ?? '',deviceIdentity.fingerprint]);
  if (currentScope !== scope) { clients.clear(); currentScope = scope; }
  const cacheKey = JSON.stringify([original.origin,deps.endpoint.device_id,deps.endpoint.identity_fingerprint]);
  let client = clients.get(cacheKey);
  if (client && Date.now()-client.usedAt > 12*60*60*1000) { clients.delete(cacheKey); client=undefined; }
  // Lists/settings poll this path. Discovery must never start a security-code
  // challenge. Only explicit registration or a foreground response may connect.
  if (!client?.auth && operation === 'getModelEndpointCatalog' && !authentication)
    throw new RemoteModelAuthenticationRequired(client?.challenge?.challengeId, consoleUrl);
  if (!client) {
    const ecdh = createECDH('prime256v1'), raw = ecdh.generateKeys();
    const encryptionPublicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1,33).toString('base64url'), y: raw.subarray(33).toString('base64url') } }).export({type:'spki',format:'der'}).toString('base64');
    const signing = { privateKey: deviceIdentity.key, publicKey: createPublicKey(deviceIdentity.key) };
    client = { ecdh, encryptionPublicKey, signing, signingPublicKey: signing.publicKey.export({type:'spki',format:'der'}).toString('base64'), clientId: randomUUID(),usedAt:Date.now() };
    if (clients.size >= 32) clients.delete(clients.keys().next().value!);
    clients.set(cacheKey,client);
  }
  client.usedAt=Date.now();
  const held = client;
  const { ecdh, encryptionPublicKey, signing, signingPublicKey } = held;
  const lifetime = signal ? AbortSignal.any([signal, AbortSignal.timeout(300000)]) : AbortSignal.timeout(300000);
  if (!held.auth) {
    const enrollment = !authentication && deps.enrollment
      ? await deps.enrollment({clientInstanceId: held.clientId, signingPublicKey, encryptionPublicKey}) : null;
    // Passive discovery must not create pairing approvals for untrusted/unregistered peers.
    if (operation === 'listAgents' && !authentication && !enrollment)
      throw new RemoteModelAuthenticationRequired(held.challenge?.challengeId, consoleUrl);
    if (held.challenge && !authentication && !enrollment) {
