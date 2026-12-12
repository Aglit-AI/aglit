import { createHash, verify } from 'node:crypto';
import { remoteRequestProofData, requestProofExpiry } from '@aglit-ai/crypto/request-proof';
import { enrolledComputerIdentities } from '../computer-identity';
import type { RemoteChatEnv } from './contracts';
import { permitsPrivateSshTransport } from './private-device-transport';
import { currentSharedDeviceTeam } from './team-device-access';

/** A computer session alone never authorizes another device. Only relay a sealed
 * project request proved by the enrolled computer itself. The source still owns
 * pairing, nonce consumption, project membership and the one-use stream. */
export async function permitsPeerProjectRequest(
  env: RemoteChatEnv, request: Request, ownerId: string, computerId: string, targetId: string
): Promise<boolean> {
  const url = new URL(request.url);
  const query = url.searchParams;
  const bootstrap = url.pathname === '/remote-access/api/auth';
  const catalog = url.pathname === '/remote-access/api/folder-sync/catalog';
  const stream = url.pathname === '/remote-access/api/ssh/stream';
  const tunnel = stream || url.pathname === '/remote-access/api/ssh/open' || url.pathname === '/remote-access/api/ssh/close';
  if ((!bootstrap && !catalog && !tunnel) || request.method !== (stream ? 'GET' : 'POST') ||
      stream !== (request.headers.get('upgrade')?.toLowerCase() === 'websocket') ||
      query.get('deviceId') !== targetId || (tunnel && query.get('projectOnly') !== '1') ||
      (bootstrap && request.headers.get('x-aglit-bootstrap-version') !== '2')) return false;
  const keys = ['deviceId', ...(tunnel ? ['projectOnly'] : []), ...(stream ? ['tunnel_id', '_v', '_nonce', '_ts', '_sig'] : [])];
  if ([...query.keys()].length !== keys.length || keys.some(key => !query.get(key))) return false;

  try {
    if (!permitsPrivateSshTransport(env, targetId)) return false;
    const version = stream ? query.get('_v') : request.headers.get('x-aglit-request-version');
    const timestamp = stream ? query.get('_ts') : request.headers.get('x-aglit-request-timestamp');
    const nonce = stream ? query.get('_nonce') : request.headers.get('x-aglit-request-nonce');
    const signature = stream ? query.get('_sig') : request.headers.get('x-aglit-request-signature');
    const sessionToken = request.headers.get(bootstrap ? 'x-aglit-bootstrap-nonce' : 'x-aglit-remote-session');
    if (version !== '2' || !timestamp || !nonce || !signature || !sessionToken) return false;
    if (bootstrap && nonce !== sessionToken) return false;
    requestProofExpiry(timestamp);
    const [source, target] = await enrolledComputerIdentities(env, [computerId, targetId], { requireEnabled: true });
    if (!source || !target || source.ownerUserId !== ownerId || target.ownerUserId !== ownerId ||
        !await currentSharedDeviceTeam(env, source, target)) return false;
    let body = {};
    if (!stream) {
      const reader = request.clone().body?.getReader();
      if (!reader) return false;
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if ((size += value.byteLength) > 128 * 1024) return false;
          chunks.push(value);
        }
      } finally { void reader.cancel().catch(() => {}); }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (bootstrap) {
        // Native enrollment or its pairing challenge only. Never carry a team
        // setup request, another viewer's key or account-management fields.
        const fields = ['clientInstanceId', 'signingPublicKey', 'signingKeyAlgorithm', 'encryptionPublicKey',
          'encryptionKeyAlgorithm', 'enrollment', 'challengeId', 'pairing'];
        if (Object.keys(input).some(key => !fields.includes(key)) || input.signingKeyAlgorithm !== 'RSA-SHA256' ||
            input.encryptionKeyAlgorithm !== 'ECDH-P256' || typeof input.signingPublicKey !== 'string' ||
            createHash('sha256').update(Buffer.from(input.signingPublicKey, 'base64')).digest('hex') !== source.publicKeyFingerprint)
          return false;
      } else if (input._aglitEncrypted !== true) return false;
      body = input;
    }
    const data = await remoteRequestProofData(body, nonce, {
      version, timestamp, method: request.method, path: url.pathname + url.search, sessionToken,
    });
    return verify('RSA-SHA256', Buffer.from(data), source.publicKey, Buffer.from(signature, 'base64'));
  } catch { return false; }
}

/** Automerge synchronization messages must never use the development public-route
 * fallback. Reuse the private transport and authenticated human-owner boundary. */
export function isPrivateFolderSyncOperation(path: string): boolean {
  let normalized = path.split('?')[0].replace(/\/+$/, '');
  for (let depth = 0; depth < 3; depth++) {
    if (/^\/(?:remote-access\/api\/)?agents\/[^/]+\/folder-sync\/exchange$/i.test(normalized)) return true;
    try { const decoded = decodeURIComponent(normalized); if (decoded === normalized) break; normalized = decoded; }
    catch { break; }
  }
  return false;
}

/** Keep the gateway alive for the sync client's existing 60-second exchange.
 * Initial inventory and queued filesystem work can exceed the ordinary deadline.
 */
export function folderSyncExchangeTimeoutMs(method: string, path: string, fallback: number): number {
  return method.toUpperCase() === 'POST' && isPrivateFolderSyncOperation(path) ? 75_000 : fallback;
}
