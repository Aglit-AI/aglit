import type { NativeTeamClientIdentity } from '../remote/private-account-device-channel';
import type { NativePeerPairing } from '../remote/peer-recovery-client';
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { PathManager } from '../../utils/path-manager';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import { createECDH, createHash, createPrivateKey, createPublicKey, type KeyObject, randomBytes, randomUUID, sign } from 'node:crypto';
import { verifyDeviceIdentityProof } from '@aglit-ai/crypto/device-identity';
import { startDevicePairingClient, verifyDevicePairingConfirmation } from '@aglit-ai/crypto/remote-device-pairing';
import { prepareEncryptedRemoteSessionRequest, prepareSignedRemoteSessionRequest, deriveRemoteSessionAesKeyFromEcdh, decryptRemoteSessionPayload, isRemoteSessionEncryptedPayload } from '@aglit-ai/crypto/remote-session-crypto';
import { decodeRemoteHttpResponse } from '@aglit-ai/crypto/remote-http-channel';
import { openRemoteBootstrapEnvelope } from '@aglit-ai/crypto/remote-bootstrap-envelope';
import type { RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { buildRuntimeApiPath } from '@aglit-ai/types/generated/runtime-api-types';
import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';
import type { RegisteredModelEndpoint } from '@aglit-ai/runtime-api/node/providers/model-connection-store';
import { remoteRequestProofData } from '@aglit-ai/crypto/request-proof';
import type { PeerRoute } from '../remote/peer-stream-network';
import { dialRelay } from '../remote/peer-stream-relay';
import { observePeerStream } from '../remote/peer-stream-status';
import { selectPeerStream } from '../remote/peer-stream-client';
import { connectPrivateSshStream } from '../remote/private-ssh-stream';
import { prepareNativeRuntimeOperation } from '../devices/native-runtime-operation';

export class RemoteModelAuthenticationRequired extends Error {
  readonly code = 'MODEL_AUTHENTICATION_REQUIRED';
  constructor(readonly challengeId?: string, readonly consoleUrl?: string) { super('Complete existing private-device authentication'); }
}
type ClientSession = {
  clientId: string; ecdh: ReturnType<typeof createECDH>; encryptionPublicKey: string;
  signing: { privateKey: KeyObject; publicKey: KeyObject }; signingPublicKey: string;
  auth?: { sessionToken: string; serverEncryptionPublicKey: string };
  pending?: Promise<void>; usedAt: number;
  bootstrapRetry?: RetryWindow;
  syncRetries?: Map<string, RetryWindow>;
  grantSignature?: string;
  challenge?: RemoteModelAuthenticationRequired;
  challengeExpiresAt?: number;
};
// Scoped to the existing account session, endpoint key and client grant.
type RetryWindow = { status: number | 'timeout'; failures: number; until: number; backgroundTimeout?: boolean };
function nextRetry(response: Response | undefined, previous?: RetryWindow): RetryWindow | undefined {
  const status = response?.status ?? 'timeout';
  if (status !== 'timeout' && status !== 403 && status !== 429 && status < 500) return;
  const failures = Math.min(5, (previous?.failures ?? 0) + 1);
  const delay = status === 403 ? 300_000 : Math.min(120_000, 10_000 * 2 ** (failures - 1));
  const now = Date.now();
  const header = response?.headers.get('retry-after') ?? '';
  const requested = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  const wait = Math.max(delay, Math.min(600_000, requested || 0));
  return { status, failures, until: now + wait + Math.random() * delay * 0.2 };
}
// A remote challenge has a bounded lifetime; an expired code must not pin this client forever.
function remoteChallengeExpiry(expiresAt: unknown, now = Date.now()): number {
  const fallback = now + 5 * 60 * 1000;
  const parsed = typeof expiresAt === 'string' ? Date.parse(expiresAt) : NaN;
  return Number.isFinite(parsed) ? Math.min(fallback, Math.max(now + 1000, parsed)) : fallback;
}
// Native process memory only. No provider credentials or viewer private keys are
// written to the model registry. A source OAuth session change drops old clients.
const clients = new Map<string, ClientSession>();
// One error line per refused key and computer every ten minutes (the log keeps errors only).
const deniedLogAt = new Map<string, number>();
// Enrollment keys a computer refused. Pollers (agent lists, folder sync, memory) call
// many times a second; re-presenting a refused key floods the destination. Wait
// before trying the same key again; a foreground request or a new grant tries now.
const REFUSED_ENROLLMENT_RETRY_MS = 10 * 60 * 1000;
const refusedEnrollmentUntil = new Map<string, number>();
export function enrollmentRefusalKey(deviceId: string, signingPublicKey: string): string {
  return deviceId + ':' + createHash('sha256').update(Buffer.from(signingPublicKey, 'base64')).digest('hex').slice(0, 16);
}
export function isEnrollmentRefused(key: string, now = Date.now()): boolean {
  const until = refusedEnrollmentUntil.get(key);
  if (until === undefined) return false;
  if (until > now) return true;
  refusedEnrollmentUntil.delete(key);
  return false;
}
export function rememberEnrollmentRefusal(key: string, now = Date.now()): void {
  if (refusedEnrollmentUntil.size >= 128) refusedEnrollmentUntil.delete(refusedEnrollmentUntil.keys().next().value!);
  refusedEnrollmentUntil.set(key, now + REFUSED_ENROLLMENT_RETRY_MS);
}
let currentScope: string | undefined;
async function privateDeviceClientGrant(deps: Parameters<typeof requestPrivateDevice>[0], ownerId: string) {
  if (deps.nativeDeviceOnly) return {};
  const approved = await deps.approvedClient?.(ownerId) ?? undefined;
  const recovery = await deps.recoveryClient?.(ownerId) ?? undefined;
  return { approved, recovery };
}
function privateDeviceClientKey(origin: URL, endpoint: Parameters<typeof requestPrivateDevice>[0]['endpoint'], hasViewerGrant: boolean) {
  return JSON.stringify([origin.origin, endpoint.device_id, endpoint.identity_fingerprint, hasViewerGrant]);
}
type PrivateTransferPhase = 'identity' | 'client-selection' | 'device-admission' | 'key-read' | 'enrollment' | 'bootstrap' | 'reauthorize' | 'send' | 'download' | 'decode' | 'total' | 'entered';
let privateTimingWindow = 0, privateTimingCount = 0, transferSequence = 0;
const privateTimingEntered = new Set<string>();
if (process.env.NODE_ENV === 'development' && process.env.AGLIT_DEV_SOURCE_ROOT)
  console.info('[PrivateTransferTiming]', { operation: 'module', phase: 'client-loaded', elapsedMs: 0 });
function reportPrivateTransferPhase(operation: 'list-agents' | 'employee-tool' | 'chat-read', phase: PrivateTransferPhase, started: number, transfer: number): void {
  const elapsedMs = Math.round(performance.now() - started);
  if (elapsedMs < 1000 && phase !== 'entered') return;
  const now = Date.now();
  if (now - privateTimingWindow >= 60000) { privateTimingWindow = now; privateTimingCount = 0; }
  if (privateTimingCount++ >= 24) return;
  if(process.env.AGLIT_DEV_USER_DATA_PATH)void appendFile(
    path.join(process.env.AGLIT_DEV_USER_DATA_PATH,'logs','perf.log'),
    JSON.stringify({event:'DevPrivateTransferPhase',observedAt:now,transfer,operation,phase,elapsedMs})+'\n','utf8').catch(()=>{});
  // Installed Staging persists warnings, not console.info. Keep the threshold
  // and shared rate limit above, and never log a device, chat or account.
  if (operation === 'chat-read' && elapsedMs >= 2000)
    console.warn('[PrivateTransferTiming]', { transfer, operation, phase, elapsedMs });
  else console.info('[PrivateTransferTiming]', { transfer, operation, phase, elapsedMs });
}
/** Uses the existing viewer bootstrap, device identity proof, request signing,
 * AES-GCM and response-frame decoder. No plaintext success or TOFU fallback. */
export async function requestPrivateDevice(deps: {
  endpoint: Pick<RegisteredModelEndpoint, 'device_id' | 'identity_fingerprint'>; origin: string; consoleOrigin?: string;
  identity(): Promise<{ ownerId: string; email: string; token: string; sessionId?: string }>;
  assertDevice(deviceId: string): Promise<void>;
  approvedClient?(ownerId: string): Promise<{ identity: NativeTeamClientIdentity; certificate: RemoteClientEnrollment } | null>;
  enrollment?(client: { clientInstanceId: string; signingPublicKey: string; encryptionPublicKey: string }): Promise<RemoteClientEnrollment | null>;
  nativePairing?(ownerId: string): Promise<NativePeerPairing | null>;
  rememberNativePairing?(ownerId: string, pairing: NativePeerPairing): Promise<void>;
  recoveryClient?(ownerId: string): Promise<{ identity: NativeTeamClientIdentity; certificate?: RemoteClientEnrollment } | null>;
  startRecovery?(ownerId: string, revokedClientInstanceId: string): Promise<unknown>;
  rememberRecoveryCertificate?(ownerId: string, certificate: RemoteClientEnrollment): Promise<void>;
  routeParameters?: { employeeId: string };
  nativeRuntimeOperation?: unknown;
  isOwnedPeer?(): Promise<boolean>;
  /** Bind this channel to the enrolled computer's signing key. */
  nativeDeviceOnly?: boolean;
}, operation: 'syncProviderAccountFolder' | 'proxyModelResponses' | 'openSshTunnel' | 'closeSshTunnel' | 'listAgents' | 'executeAgentTool' | 'codexMemoryBackend' | 'publishCodexMemorySnapshot' | 'exchangeTaskReassignment' | 'listFolderSyncCatalog' | 'nativeRuntimeRequest', body: unknown, signal?: AbortSignal, authentication?: { challenge_id?: string; code?: string }, options?: { foreground?: boolean; employeeSource?: boolean; ownerChatRead?: boolean }): Promise<Response> {
  const nativeOperation = operation === 'nativeRuntimeRequest'
    ? prepareNativeRuntimeOperation(deps.nativeRuntimeOperation, deps.endpoint.device_id) : undefined;
  if (nativeOperation) body = nativeOperation.body;
  let route: string;
  if (operation === 'nativeRuntimeRequest') {
    route = nativeOperation!.path;
  } else if (operation === 'executeAgentTool') {
    const employeeId = deps.routeParameters?.employeeId;
    if (!employeeId?.trim()) throw Error('Explicit employee required for the private device operation');
    route = buildRuntimeApiPath(operation, { employeeId });
  } else {
    route = buildRuntimeApiPath(operation, {});
  }
  // Rate-limited duration records only. Correlate phases with a process-local
  // sequence number, never a device ID, account, task, request body or URL.
  const devTiming = process.env.NODE_ENV === 'development' && Boolean(process.env.AGLIT_DEV_SOURCE_ROOT);
  const ownerRead = operation === 'nativeRuntimeRequest' && options?.ownerChatRead === true;
  const timing = ownerRead || operation === 'listAgents' || operation === 'executeAgentTool';
  const timingOperation = ownerRead ? 'chat-read' : operation === 'listAgents' ? 'list-agents' : 'employee-tool';
  const transfer = timing ? ++transferSequence : 0;
  const started = timing ? performance.now() : 0;
  if (timing && devTiming && !privateTimingEntered.has(timingOperation)) {
    privateTimingEntered.add(timingOperation); reportPrivateTransferPhase(timingOperation, 'entered', started, transfer);
  }
  let phaseStarted = started, waitingPhase: PrivateTransferPhase = 'identity';
  const completePhase = (phase: PrivateTransferPhase) => {
    if (timing) { reportPrivateTransferPhase(timingOperation, phase, phaseStarted, transfer); phaseStarted = performance.now(); }
  };
  try {
  const owner = await deps.identity(); completePhase('identity'); waitingPhase = 'device-admission';
  await deps.assertDevice(deps.endpoint.device_id); completePhase('device-admission'); waitingPhase = 'key-read';
  const deviceIdentity = await readRemoteDeviceIdentity(PathManager.getUserDataPath()); completePhase('key-read'); waitingPhase = 'client-selection';
  const original = new URL(deps.origin);
  if (original.protocol !== 'https:' && !(process.env.NODE_ENV === 'development' && original.protocol === 'http:' && original.hostname === '127.0.0.1')) throw Error('Secure Aglit origin required');
  const url = (route: string) => { const result = new URL('/remote-access/api' + route, original.origin); result.searchParams.set('deviceId', deps.endpoint.device_id); return result; };
  const consoleUrl = new URL(buildRemoteBrowserRoutePath('deviceHome', { deviceId: deps.endpoint.device_id }), deps.consoleOrigin ?? original.origin).href;
  const scope = JSON.stringify([owner.ownerId,owner.email,owner.sessionId ?? '',deviceIdentity.fingerprint]);
  if (currentScope !== scope) { clients.clear(); currentScope = scope; }
  // A grant is sealed to this computer. For same-owner peers use its enrolled
  // key for both bootstrap and sync, retaining normal pairing and refusal checks.
  // A viewer recovery grant can be issued by the receiving computer itself.
  // It cannot prove the sender of a handoff. Use the same enrolled device
  // channel for the whole exchange, including preflight and return trips.
  if ((operation === 'syncProviderAccountFolder' || operation === 'exchangeTaskReassignment') &&
      await deps.isOwnedPeer?.())
    deps = { ...deps, nativeDeviceOnly: true };
  const { approved, recovery: viewerRecovery } = await privateDeviceClientGrant(deps, owner.ownerId);
  // A viewer recovery certificate issued by the destination cannot identify
  // the sending employee. Only use a team grant explicitly issued by that
  // destination to this computer's enrolled key. The peer verifies it again.
  const sourceGrant = options?.employeeSource && viewerRecovery && approved &&
    approved.certificate.issuerDeviceId === deps.endpoint.device_id &&
    approved.certificate.signingPublicKey === deviceIdentity.publicKey &&
    approved.certificate.account === owner.email.trim().toLowerCase();
  const recovery = sourceGrant ? undefined : viewerRecovery;
  const chosen = recovery ?? approved;
  const savedNative = chosen ? null : await deps.nativePairing?.(owner.ownerId);
  const matchesDevice = (certificate: RemoteClientEnrollment) =>
    certificate.issuerDeviceId === deps.endpoint.device_id &&
    certificate.signingPublicKey === deviceIdentity.publicKey &&
    certificate.account === owner.email.trim().toLowerCase();
  let native = savedNative && matchesDevice(savedNative.certificate) ? savedNative : undefined;
  // A team approval can be issued directly to this computer's registered key.
  // Keep the native session slot shared with the project stream. Never substitute
  // the viewer's signing key, or start pairing to recover a background request.
  if (!native && deps.nativeDeviceOnly &&
      (operation === 'listFolderSyncCatalog' || operation === 'openSshTunnel' || operation === 'closeSshTunnel' ||
       operation === 'exchangeTaskReassignment')) {
    const grant = await deps.approvedClient?.(owner.ownerId);
    if (grant && matchesDevice(grant.certificate) &&
        grant.certificate.clientInstanceId === grant.identity.clientInstanceId) {
      const key = createPrivateKey(grant.identity.encryptionPrivateKey);
      const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
      const jwk = key.export({ format: 'jwk' });
      if (publicKey === grant.certificate.encryptionPublicKey && jwk.crv === 'P-256' && jwk.d)
        native = { certificate: grant.certificate, encryptionPrivateKey: Buffer.from(jwk.d, 'base64url').toString('hex') };
    }
  }
  // Reuse one session when both paths sign with the enrolled device key. A second
  // bootstrap with new encryption keys would revoke the first session.
  // Keep the paired viewer (including any SSH stream) on its own session.
  const cacheKey = privateDeviceClientKey(original, deps.endpoint, Boolean(chosen)) +
    (sourceGrant ? ':employee-source' : '');
  const grantSignature = recovery
    ? 'recovery:' + recovery.identity.clientInstanceId + ':' + (recovery.certificate?.signature ?? '')
    : approved?.certificate.signature ?? native?.certificate.signature;
  let client = clients.get(cacheKey);
  if (client?.grantSignature !== grantSignature) client = undefined;
  if (client && Date.now()-client.usedAt > 12*60*60*1000) { clients.delete(cacheKey); client=undefined; }
  // Lists/settings poll this path. Discovery must never start a security-code
  // challenge. Only explicit registration or a foreground response may connect.
  if (!client) {
    const ecdh = createECDH('prime256v1');
    if (chosen) {
      const key = createPrivateKey(chosen.identity.encryptionPrivateKey).export({ format: 'jwk' });
      if (key.crv !== 'P-256' || !key.d) throw Error('Invalid approved client encryption key');
      ecdh.setPrivateKey(Buffer.from(key.d, 'base64url'));
    } else if (native) {
      ecdh.setPrivateKey(Buffer.from(native.encryptionPrivateKey, 'hex'));
    } else ecdh.generateKeys();
    const raw = ecdh.getPublicKey();
    const encryptionPublicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1,33).toString('base64url'), y: raw.subarray(33).toString('base64url') } }).export({type:'spki',format:'der'}).toString('base64');
    const privateKey = recovery ? createPrivateKey(recovery.identity.privateKey)
      : approved && approved.certificate.signingPublicKey !== deviceIdentity.publicKey
        ? createPrivateKey(approved.identity.privateKey) : deviceIdentity.key;
    const signing = { privateKey, publicKey: createPublicKey(privateKey) };
    client = { ecdh, encryptionPublicKey, signing, signingPublicKey: signing.publicKey.export({type:'spki',format:'der'}).toString('base64'), clientId: chosen?.identity.clientInstanceId ?? native?.certificate.clientInstanceId ?? randomUUID(), grantSignature, usedAt:Date.now() };
    if (clients.size >= 32) clients.delete(clients.keys().next().value!);
    clients.set(cacheKey,client);
  }
  client.usedAt=Date.now();
  const held = client;
  const { ecdh, encryptionPublicKey, signing, signingPublicKey } = held;
  const passive = !authentication && !options?.foreground && [
    'listAgents', 'syncProviderAccountFolder', 'codexMemoryBackend', 'publishCodexMemorySnapshot',
    'exchangeTaskReassignment', 'listFolderSyncCatalog', 'nativeRuntimeRequest',
  ].includes(operation);
  // A refused team renewal must not suppress another team's catalog or a
  // personal grant. Both operations use the same encrypted endpoint.
  const sync = operation === 'syncProviderAccountFolder'
    ? body as { team_id?: string; part?: string } | undefined : undefined;
  const syncKey = sync ? JSON.stringify([sync.team_id, sync.part]) : undefined;
  // Passive sync and employee inventory can have much shorter deadlines than
  // an explicit chat read. Share successful bootstraps, but don't let a local
  // background timeout suppress the next read for up to two minutes. This
  // never overrides an HTTP response, an enrollment refusal or a challenge.
  const canRetryBootstrap = (retry?: RetryWindow) =>
    ownerRead && retry?.status === 'timeout' && retry.backgroundTimeout === true;
  const checkRetry = (retry?: RetryWindow) => {
    if (canRetryBootstrap(retry)) return;
    if (passive && retry && retry.until > Date.now())
      throw Error('Private device retry deferred after ' +
        (retry.status === 'timeout' ? 'timeout' : 'HTTP ' + retry.status));
  };
  if (syncKey) checkRetry(held.syncRetries?.get(syncKey));
  if (!held.auth && !held.pending) checkRetry(held.bootstrapRetry);
  // The viewer owns the signaling subscription and cancels it on a switch
  // or close. A finite request timer would interrupt a healthy desktop.
  const isSignalingStream = nativeOperation?.stream &&
    /^\/chats\/[^/]+\/remote-desktop\/webrtc\/sessions\/[^/]+\/events$/.test(nativeOperation.path);
  const lifetime = isSignalingStream && signal ? signal
    : signal ? AbortSignal.any([signal, AbortSignal.timeout(300000)]) : AbortSignal.timeout(300000);
  completePhase('client-selection');
  if (ownerRead && !held.auth && held.pending) {
    const before = held.bootstrapRetry;
    try { await held.pending; }
    catch (error) {
      if (before === held.bootstrapRetry || !canRetryBootstrap(held.bootstrapRetry) || lifetime.aborted) throw error;
      // No tool request has been sent. Join or create just one new bootstrap
      // below, using this read's own deadline and the normal enrollment checks.
    }
  }
  if (!held.auth) {
    waitingPhase = 'enrollment';
    const enrollment = recovery ? recovery.certificate ?? null : approved?.certificate ?? native?.certificate ??
      (!authentication && deps.enrollment ? await deps.enrollment({clientInstanceId: held.clientId, signingPublicKey, encryptionPublicKey}) : null);
    completePhase('enrollment'); waitingPhase = 'bootstrap';
    // Passive discovery must not create pairing approvals for untrusted/unregistered peers.
    if (passive && !enrollment)
      throw new RemoteModelAuthenticationRequired(held.challenge?.challengeId, consoleUrl);
    if (held.challenge && !authentication && (!enrollment || deps.nativeDeviceOnly)) {
      if (!held.challengeExpiresAt || Date.now() < held.challengeExpiresAt) throw held.challenge;
      // This folder/endpoint was already selected by its owner. Re-run the normal
      // bootstrap after expiry; the fresh challenge still requires its pairing proof.
      held.challenge = undefined;
      held.challengeExpiresAt = undefined;
    }
    // A peer-issued renewal and a certificate issued by the destination can
    // use the same signing key. Only the latter gets its own retry window,
    // matching the receiver's revocation check. Never log the certificate.
    const key = enrollmentRefusalKey(deps.endpoint.device_id, signingPublicKey);
    const refusalKey = enrollment?.issuerDeviceId === deps.endpoint.device_id
      ? createHash('sha256').update(enrollment.signature).digest('hex') + ':' + key
      : key;
    if (enrollment && !authentication && !options?.foreground && isEnrollmentRefused(refusalKey))
      throw Error('Private device authentication denied (HTTP 401: enrollment_pairing_required) key ' +
        refusalKey.slice(refusalKey.lastIndexOf(':') + 1) + '; not retried for 10 minutes');
    // Enrollment can yield while a sibling catalog or grant request
    // finishes bootstrapping. Reuse its result instead of revoking it.
    if (!held.auth && !held.pending) checkRetry(held.bootstrapRetry);
    if (!held.auth) held.pending ??= (async () => {
      const postBootstrap = async (verification?: Record<string, unknown>): Promise<any> => {
        const requestNonce = randomBytes(32).toString('base64url');
        // The account relay maps this public route to the device's private bootstrap handler.
        const bootstrapUrl = url('/auth');
        const payload = {clientInstanceId:held.clientId,signingPublicKey,signingKeyAlgorithm:'RSA-SHA256',
          encryptionPublicKey,encryptionKeyAlgorithm:'ECDH-P256',...verification};
        // At bootstrap there is no remote session yet. Bind the same v2 proof
        // to the fresh bootstrap nonce and the exact destination instead.
        // Sign it with the enrolled key every time: the relay refuses an unsigned bootstrap
        // from a session bound to this computer (Joe's handoffs, 2026-12-14: peer_proof_missing).
        const projectProof: Record<string, string> = {};
        {
          const timestamp = String(Date.now());
          const data = await remoteRequestProofData(payload, requestNonce, {
            version: '2', timestamp, method: 'POST', path: bootstrapUrl.pathname + bootstrapUrl.search, sessionToken: requestNonce,
          });
          projectProof['x-aglit-request-version'] = '2';
          projectProof['x-aglit-request-timestamp'] = timestamp;
          projectProof['x-aglit-request-nonce'] = requestNonce;
          projectProof['x-aglit-request-signature'] = sign('RSA-SHA256', Buffer.from(data), signing.privateKey).toString('base64');
        }
        const bootstrapSignal = AbortSignal.any([lifetime, AbortSignal.timeout(15000)]);
        const bootstrap = await fetch(bootstrapUrl, { method: 'POST', redirect: 'error', signal: bootstrapSignal,
          headers: { ...Object.fromEntries(new Headers(createBearerAuthHeaders(owner.token)).entries()),'content-type':'application/json','x-aglit-user-email':owner.email,
            'x-aglit-bootstrap-version':'2','x-aglit-bootstrap-nonce':requestNonce, ...projectProof },
          body: JSON.stringify(payload) }).catch(error => {
            if (passive && bootstrapSignal.aborted && bootstrapSignal.reason?.name === 'TimeoutError')
              held.bootstrapRetry = { ...nextRetry(undefined, held.bootstrapRetry)!, backgroundTimeout: !ownerRead };
            throw error;
          });
        held.bootstrapRetry = nextRetry(bootstrap, held.bootstrapRetry);
        if (Number(bootstrap.headers.get('content-length') ?? 0)>65536) { await bootstrap.body?.cancel(); throw Error('Private device authentication response is too large'); }
        const reader=bootstrap.body?.getReader(); if(!reader)throw Error('Invalid model authentication response');
        const chunks:Uint8Array[]=[];let size=0;
        try { for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>65536)throw Error('Invalid model authentication response');chunks.push(next.value)} }
        finally {await reader.cancel().catch(()=>undefined);reader.releaseLock()}
        const raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!bootstrap.ok) {
          // A project must retain its registered signing key. A foreground open can
          // request local pairing for that key, while background sync keeps failing closed.
          if (verification?.enrollment && deps.nativeDeviceOnly && options?.foreground &&
              bootstrap.status === 401 && raw?.reason === 'enrollment_pairing_required') {
            const pairing = await postBootstrap();
            if (pairing?.authenticated !== false || pairing.requiresTwoFactor !== true)
              throw Error('The source must require a local security code to restore project access');
            return pairing;
          }
          // A computer that revoked the key just presented says so with enrollmentRevoked.
          // Older computers answer only enrollment_pairing_required; a foreground
          // verification treats that the same way, since the fresh client still
          // needs the computer's local code. Never present the refused key again.
          if ((raw?.enrollmentRevoked === true ||
              options?.foreground && raw?.reason === 'enrollment_pairing_required') &&
              verification?.enrollment && !sourceGrant && !deps.nativeDeviceOnly && deps.startRecovery) {
            await deps.startRecovery(owner.ownerId, held.clientId);
            if (clients.get(cacheKey) === held) clients.delete(cacheKey);
            throw new RemoteModelAuthenticationRequired(undefined, consoleUrl);
          }
          if (verification?.enrollment && bootstrap.status === 401 && raw?.reason === 'enrollment_pairing_required')
            rememberEnrollmentRefusal(refusalKey);
          const reason = raw?.reason ?? raw?.code ?? raw?.error;
          const detail = typeof reason === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,95}$/.test(reason) ? ': '+reason : '';
          // Name the refused key (public fingerprint) so it matches the destination's log line.
          const presented = createHash('sha256').update(Buffer.from(signingPublicKey, 'base64')).digest('hex').slice(0, 16);
          const logKey = deps.endpoint.device_id + ':' + presented + ':' + bootstrap.status;
          if ((deniedLogAt.get(logKey) ?? 0) < Date.now() - 10 * 60 * 1000) {
            if (deniedLogAt.size > 64) deniedLogAt.clear();
            deniedLogAt.set(logKey, Date.now());
            console.error('[PrivateDevice] authentication denied', { status: bootstrap.status, reason: detail.slice(2) || undefined,
              target: deps.endpoint.device_id, keyFingerprint: presented, enrollment: Boolean(verification?.enrollment) });
          }
          throw Error('Private device authentication denied (HTTP '+bootstrap.status+detail+') key '+presented);
        }
        if (raw?.authenticated === false) return raw;
        return openRemoteBootstrapEnvelope(raw, {
          requestNonce, httpStatus: bootstrap.status, path: bootstrapUrl.pathname,
          deviceId: deps.endpoint.device_id, authenticatedEmail: owner.email.trim().toLowerCase(),
          clientEncryptionPublicKey: encryptionPublicKey, clientSigningPublicKey: signingPublicKey,
        }, (envelope, serverPublicKey) => decryptRemoteSessionPayload(
          deriveRemoteSessionAesKeyFromEcdh({
            privateKeyBase64: Buffer.from(ecdh.getPrivateKey().toString('hex').padStart(64, '0'), 'hex').toString('base64'),
            serverPublicKeyBase64: serverPublicKey,
          }), envelope));
      };
      const challengeId = authentication?.challenge_id, code = authentication?.code;
      if (Boolean(challengeId) !== Boolean(code)) throw Error('Model endpoint verification code and challenge are required together');
      if (challengeId && (deps.nativeDeviceOnly || held.challenge?.challengeId) && held.challenge?.challengeId !== challengeId)
        throw Error('Model endpoint challenge changed; reconnect the endpoint');
      let auth: any;
      if (challengeId && code) {
        const pairing = await startDevicePairingClient(code, { deviceId:deps.endpoint.device_id,
          authenticatedEmail:owner.email.trim().toLowerCase(), challengeId, clientInstanceId:held.clientId,
          clientSigningPublicKey:signingPublicKey, clientEncryptionPublicKey:encryptionPublicKey });
        const started = await postBootstrap({ challengeId, pairing:{ version:1, stage:'start', message:pairing.message } });
        const exchange = started.pairing;
        if (started.authenticated === true || exchange?.version !== 1 ||
            typeof exchange.exchangeId !== 'string' || !/^[a-f0-9-]{36}$/.test(exchange.exchangeId) ||
            typeof exchange.message !== 'string') throw Error('Model endpoint pairing response is invalid');
        const proof = pairing.finish(exchange.message);
        auth = await postBootstrap({ challengeId, pairing:{ version:1, stage:'finish', exchangeId:exchange.exchangeId, message:proof.message } });
        if (auth.devicePairingProof?.version !== 1 || auth.devicePairingProof.exchangeId !== exchange.exchangeId)
          throw Error('Model endpoint pairing confirmation is invalid');
        verifyDevicePairingConfirmation(proof.sessionKey, exchange.exchangeId,
          auth.deviceIdentityProof, auth.devicePairingProof.confirmation);
      } else if (enrollment) {
        const nonce = randomUUID(), timestamp = String(Date.now());
        const proof = await remoteRequestProofData({certificate: enrollment, targetDeviceId: deps.endpoint.device_id}, nonce,
          {version: '2', timestamp, method: 'POST', path: '/auth/enrollment', sessionToken: enrollment.signature});
        auth = await postBootstrap({enrollment: {certificate: enrollment, proof: {nonce, timestamp,
          signature: sign('RSA-SHA256', Buffer.from(proof), signing.privateKey).toString('base64')}}});
      } else auth = await postBootstrap();
      const sessionId=auth.remoteSessionId??auth.sessionId;
      if(auth.requiresTwoFactor===true) {
        const challengeId = typeof auth.challenge?.challengeId==='string' ? auth.challenge.challengeId : typeof auth.challenge?.id==='string' ? auth.challenge.id : undefined;
        held.challengeExpiresAt = remoteChallengeExpiry(auth.challenge?.expiresAt);
        held.challenge = new RemoteModelAuthenticationRequired(challengeId, consoleUrl);
        throw held.challenge;
      }
      if(auth.authenticated!==true||typeof sessionId!=='string'||typeof auth.sessionToken!=='string'||typeof auth.serverEncryptionPublicKey!=='string')
        throw Error('Model endpoint authentication denied');
      await verifyDeviceIdentityProof(auth.deviceIdentityProof,{deviceId:deps.endpoint.device_id,authenticatedEmail:owner.email,sessionId,sessionToken:auth.sessionToken,
        clientEncryptionPublicKey:encryptionPublicKey,clientSigningPublicKey:signingPublicKey,serverEncryptionPublicKey:auth.serverEncryptionPublicKey},deps.endpoint.identity_fingerprint);
      held.auth={sessionToken:auth.sessionToken,serverEncryptionPublicKey:auth.serverEncryptionPublicKey};
      held.challenge=undefined;
      held.challengeExpiresAt=undefined;
      // Keep the certificate the computer itself issued at code pairing, so a restart
      // restores this recovery client without another code. Only an exact match is kept.
      const issued = auth.clientEnrollment as RemoteClientEnrollment | undefined;
      if (challengeId && code && issued && issued.issuerDeviceId === deps.endpoint.device_id &&
          issued.clientInstanceId === held.clientId && issued.signingPublicKey === signingPublicKey &&
          issued.encryptionPublicKey === encryptionPublicKey && issued.account === owner.email.trim().toLowerCase()) {
        if (recovery) await deps.rememberRecoveryCertificate?.(owner.ownerId, issued).catch(() => undefined);
        else if (deps.nativeDeviceOnly && deps.rememberNativePairing) {
          await deps.rememberNativePairing(owner.ownerId, {
            certificate: issued, encryptionPrivateKey: ecdh.getPrivateKey().toString('hex').padStart(64, '0'),
          });
          held.grantSignature = issued.signature;
          refusedEnrollmentUntil.delete(refusalKey);
        }
      }
    })().finally(()=>{held.pending=undefined});
    await held.pending; completePhase('bootstrap');
  }
  waitingPhase = 'reauthorize';
  const auth=held.auth!;
  const current = await deps.identity(); if (current.ownerId !== owner.ownerId || current.email !== owner.email || current.token !== owner.token) throw Error('Model account changed');
  completePhase('reauthorize'); waitingPhase = 'send';
  await deps.assertDevice(deps.endpoint.device_id);
  const target = url(route);
  if (deps.nativeDeviceOnly && (operation === 'openSshTunnel' || operation === 'closeSshTunnel'))
    target.searchParams.set('projectOnly', '1');
  if (nativeOperation) for (const [key, value] of nativeOperation.query) {
    if (key !== 'deviceId') target.searchParams.append(key, value);
  }
  // These are routing context only; the destination's consolidated middleware
  // independently authenticates the original employee and device owner.
  if (deps.routeParameters?.employeeId)
    target.searchParams.set('employeeId', deps.routeParameters.employeeId);
  const encryption = { privateKeyBase64: Buffer.from(ecdh.getPrivateKey().toString('hex').padStart(64, '0'), 'hex').toString('base64'), serverPublicKeyBase64: auth.serverEncryptionPublicKey };
  const method = nativeOperation?.method ?? (operation === 'listAgents' ? 'GET' : 'POST');
  const prepared = (method === 'GET' ? prepareSignedRemoteSessionRequest : prepareEncryptedRemoteSessionRequest)(body, {
    encryption, signing: { privateKeyBase64: signing.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), algorithm: 'RSA-SHA256' },
    remoteSessionToken: auth.sessionToken, requestContext: { method, path: target.pathname + target.search },
    headers: { ...Object.fromEntries(new Headers(createBearerAuthHeaders(owner.token)).entries()), 'x-aglit-user-email': owner.email, 'x-aglit-client-instance': held.clientId }, randomBytes: n => new Uint8Array(randomBytes(n)), generateNonce: randomUUID,
    signRequest: ({ dataToSign }) => sign('RSA-SHA256', Buffer.from(dataToSign), signing.privateKey).toString('base64'),
  });
  const recordSyncResult = (result?: Response) => {
    if (!syncKey) return;
    const retries = held.syncRetries ??= new Map<string, RetryWindow>();
    const window = nextRetry(result, retries.get(syncKey));
    if (window) {
      if (!retries.has(syncKey) && retries.size >= 32) retries.delete(retries.keys().next().value!);
      retries.set(syncKey, window);
    } else retries.delete(syncKey);
  };
  if (syncKey) checkRetry(held.syncRetries?.get(syncKey));
  lifetime.throwIfAborted();
  let response = await fetch(target, { method, redirect: 'error', signal: lifetime,
    headers: { ...prepared.headers, 'content-type': 'application/json',
      accept: nativeOperation?.stream || operation === 'proxyModelResponses' && (body as { stream?: boolean })?.stream === true ? 'text/event-stream' : 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(prepared.jsonBody) }) }).catch(error => {
      // A caller navigating away is not a failed peer. Only back off a real
      // deadline, which otherwise appears at the edge as a client disconnect.
      if (passive && lifetime.aborted && lifetime.reason?.name === 'TimeoutError') recordSyncResult();
      throw error;
    });
  recordSyncResult(response);
  completePhase('send'); waitingPhase = 'download';
  if (operation === 'openSshTunnel' || operation === 'closeSshTunnel') {
    const reader = response.body?.getReader(), chunks: Uint8Array[] = []; let size = 0;
    if (!reader) throw Error('Missing private channel response');
    try {
      for (;;) { const next = await reader.read(); if (next.done) break;
        size += next.value.byteLength; if (size > 128 * 1024) throw Error('Private channel response too large'); chunks.push(next.value); }
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    response = new Response(Buffer.concat(chunks), { status: response.status, headers: response.headers });
  }
  completePhase('download'); waitingPhase = 'decode';
  let rejectionCode='';
  if(response.status===401)try{
    const denial=await response.clone().json() as {code?:unknown;reason?:unknown;error?:unknown};
    const value=denial.code??denial.reason??denial.error;
    if(typeof value==='string'&&/^[a-zA-Z][a-zA-Z0-9_]{0,95}$/.test(value))rejectionCode=value;
  }catch{ /* Encrypted denials are inspected only after verified decoding. */ }
  const key = deriveRemoteSessionAesKeyFromEcdh(encryption);
  response = await decodeRemoteHttpResponse(response, { requestNonce: prepared.headers['x-aglit-request-nonce'], isEnvelope: isRemoteSessionEncryptedPayload,
    decrypt: envelope => decryptRemoteSessionPayload(key, envelope) });
  completePhase('decode');
  if (response.status===401) {
    if (held.auth === auth) held.auth=undefined;
    // Only machine-readable denial identifiers, never response bodies or secrets.
    let reason=rejectionCode?' ('+rejectionCode+')':'';
    try { const denial=await response.json() as {code?:unknown;reason?:unknown;error?:unknown};
      const value=denial.code??denial.reason??denial.error;
      if(typeof value==='string'&&/^[a-zA-Z][a-zA-Z0-9_]{0,95}$/.test(value))reason=' ('+value+')';
    } catch { await response.body?.cancel().catch(()=>undefined); }
    throw Error('Private device request unauthorized'+reason+'; reconnect the endpoint');
  }
  return response;
  } finally {
    if (timing) { reportPrivateTransferPhase(timingOperation, waitingPhase, phaseStarted, transfer); reportPrivateTransferPhase(timingOperation, 'total', started, transfer); }
  }
}

/** Foreground verification of one computer. Unlike passive discovery it may start the
 * computer's local-code challenge; the code itself always comes from the user. */
export async function verifyPrivateDevice(deps: Parameters<typeof requestPrivateDevice>[0],
  authentication?: { challenge_id: string; code: string }): Promise<{ verified: boolean; status: number }> {
  const response = await requestPrivateDevice(deps, 'listAgents', {}, AbortSignal.timeout(60000), authentication, { foreground: true });
  await response.body?.cancel().catch(() => undefined);
  return { verified: response.ok, status: response.status };
}

/** Models and SSH share the same verified viewer bootstrap and encrypted channel. */
export function requestRemoteModel(deps: Parameters<typeof requestPrivateDevice>[0], path: 'catalog' | 'responses', body: unknown, signal?: AbortSignal, authentication?: { challenge_id?: string; code?: string }) {
  return requestPrivateDevice(deps, path === 'catalog' ? 'syncProviderAccountFolder' : 'proxyModelResponses',
    path === 'catalog' ? { ...(body as Record<string, unknown>), part: 'manifest' } : body, signal, authentication);
}

/** Bootstrap and host-key exchange remain on the authenticated encrypted HTTP
 * channel. Only standard SSH ciphertext travels on this one-use signed stream. */
export async function preparePrivateSshWebSocket(deps: Parameters<typeof requestPrivateDevice>[0], tunnelId: string, secret: string, peerRoute?: PeerRoute) {
  if (!/^[a-f0-9-]{36}$/.test(tunnelId)) throw Error('Invalid SSH stream');
  const owner = await deps.identity(); await deps.assertDevice(deps.endpoint.device_id);
  const origin = new URL(deps.origin);
  if (origin.protocol !== 'https:' && !(process.env.NODE_ENV === 'development' && origin.protocol === 'http:' && origin.hostname === '127.0.0.1')) throw Error('Secure Aglit origin required');
  const { approved, recovery } = await privateDeviceClientGrant(deps, owner.ownerId);
  const client = clients.get(privateDeviceClientKey(origin, deps.endpoint, Boolean(recovery ?? approved)));
  const identity = await readRemoteDeviceIdentity(PathManager.getUserDataPath());
  if (!client?.auth || currentScope !== JSON.stringify([owner.ownerId, owner.email, owner.sessionId ?? '', identity.fingerprint])) throw Error('Verify and prepare the SSH endpoint first');
  const peer = await selectPeerStream(peerRoute, secret, origin.origin === 'https://staging.aglit.ai'
    ? ticket => dialRelay(origin, deps.endpoint.device_id, ticket, !!deps.nativeDeviceOnly, async path => {
      const nonce = randomUUID(), timestamp = String(Date.now());
      const data = await remoteRequestProofData({}, nonce, {version:'2', timestamp, method:'GET', path, sessionToken:nonce});
      return {
        'x-aglit-request-version': '2',
        'x-aglit-request-nonce': nonce,
        'x-aglit-request-timestamp': timestamp,
        'x-aglit-request-signature': sign('RSA-SHA256', Buffer.from(data), client.signing.privateKey).toString('base64'),
        ...Object.fromEntries(new Headers(createBearerAuthHeaders(owner.token)).entries()),
        'x-aglit-user-email': owner.email,
        'x-aglit-client-instance': client.clientId,
      };
      })
    : undefined);
  const url = new URL('/remote-access/api' + buildRuntimeApiPath('streamSshTunnel', {}), peer.origin);
  url.searchParams.set('deviceId', deps.endpoint.device_id); url.searchParams.set('tunnel_id', tunnelId);
  if (deps.nativeDeviceOnly) url.searchParams.set('projectOnly', '1');
  const nonce = randomUUID(), timestamp = String(Date.now());
  const data = await remoteRequestProofData({}, nonce, { version: '2', timestamp, method: 'GET', path: url.pathname + url.search, sessionToken: client.auth.sessionToken });
  url.searchParams.set('_v', '2'); url.searchParams.set('_ts', timestamp); url.searchParams.set('_nonce', nonce);
  url.searchParams.set('_sig', sign('RSA-SHA256', Buffer.from(data), client.signing.privateKey).toString('base64'));
  url.protocol = 'wss:';
  return { relayed: peer.relayed, url: url.href, certificate: peer.certificate, headers: { 'X-Aglit-Remote-Session': client.auth.sessionToken } };
}

export async function openPrivateSshWebSocket(deps: Parameters<typeof requestPrivateDevice>[0], tunnelId: string, secret: string, peerRoute?: PeerRoute) {
  const request = await preparePrivateSshWebSocket(deps, tunnelId, secret, peerRoute);
  const connection = await connectPrivateSshStream(request);
  observePeerStream(connection.socket, request.relayed ? 'relay' : 'direct');
  return connection;
}
