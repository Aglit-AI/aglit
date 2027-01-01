import { createHash, verify } from 'node:crypto';
import { remoteRequestProofData, requestProofExpiry } from '@aglit-ai/crypto/request-proof';
import { isRemoteSessionEncryptedPayload } from '@aglit-ai/crypto/remote-session-crypto';
import { enrolledComputerIdentities } from '../computer-identity';
import type { RemoteChatEnv } from './contracts';
import { hostedRelaySelected } from './hosted-relay-routing';
import { permitsPrivateSshTransport } from './private-device-transport';
import { teamExtension } from '../team-extension';
import { currentSharedDeviceTeam } from './team-device-access';

export function isProjectTunnelRequest({ pathname, searchParams }: URL): boolean {
  return (pathname === '/remote-access/api/ssh/open' || pathname === '/remote-access/api/ssh/close' || pathname === '/remote-access/api/peer/transport') &&
    searchParams.getAll('projectOnly').length === 1 && searchParams.get('projectOnly') === '1';
}

export function usesHostedPeerControl(env: RemoteChatEnv, targetId: string): boolean {
  return Boolean(env.AGLIT_HOSTED_RELAY) && hostedRelaySelected(env, targetId);
}

/** A computer session alone never authorizes another device. Only relay a sealed
 * request proved by the enrolled computer itself. The destination still checks
 * pairing, nonce consumption and the specific project or provider grant. */
export async function permitsSignedPeerRequest(
  env: RemoteChatEnv, request: Request, ownerId: string, computerId: string, targetId: string,
  refused?: (reason: string) => void
): Promise<boolean> {
  const url = new URL(request.url);
  const query = url.searchParams;
  // Every refusal here reaches the computer as a bare 403 device_forbidden. Say which check
  // refused it: on 2026-12-14 a teammate's grant renewal stayed refused with nothing to read.
  const deny = (reason: string): false => {
    // One line of JSON: the packaged server forwards only single-string marker lines.
    console.log('[remote-auth] Signed peer request denied ' + JSON.stringify({ reason, source: computerId, target: targetId, path: url.pathname }));
    refused?.(reason);
    return false;
  };
  const bootstrap = url.pathname === '/remote-access/api/auth';
  const catalog = url.pathname === '/remote-access/api/folder-sync/catalog';
  // Catalog and lease renewal share this one endpoint. No inference or
  // model settings routes are admitted by a computer-scoped session.
  const providerSync = url.pathname === '/remote-access/api/models/provider-accounts/sync';
  if (providerSync && (request.headers.get('x-aglit-encrypted') !== '1' ||
      request.headers.get('content-type') !== 'application/json' || request.headers.has('upgrade'))) return deny('provider_sync_shape');
  // Employee handoffs: a computer lists a peer's employees, runs an employee tool
  // there, or exchanges a task reassignment. Each is signed by the enrolled computer
  // and end-to-end encrypted; the destination still authenticates the employee.
  const agentList = url.pathname === '/remote-access/api/agents';
  const agentToolEmployee = /^\/remote-access\/api\/agents\/([^/]+)\/tools\/execute$/.exec(url.pathname)?.[1];
  const reassignment = url.pathname === '/remote-access/api/models/task-reassignments';
  // The destination checks both chat access and the saved notification audience.
  // Admit only the signed, bodyless presentation read, never a general chat read.
  const presentation = /^\/remote-access\/api\/chats\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/notification-presentation\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(url.pathname);
  if (presentation && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(query.get('employeeId') ?? ''))
    return deny('employee_mismatch');
  const employeeRoute = presentation || agentList || Boolean(agentToolEmployee) || reassignment;
  const relay = url.pathname === '/remote-access/api/peer/transport';
  if (relay && (env.ENVIRONMENT !== 'staging' || url.hostname !== 'staging.aglit.ai' ||
      request.headers.get('upgrade')?.toLowerCase() !== 'websocket')) return deny('relay_shape');
  const projectTunnel = isProjectTunnelRequest(url);
  // A controller can initiate a private owner shell without hosting one.
  // Keep owner shell coordination separate from shared project permissions.
  const ownerTunnel = !query.has('projectOnly') && (
    relay || url.pathname === '/remote-access/api/ssh/open' || url.pathname === '/remote-access/api/ssh/close');
  if (ownerTunnel && !relay && (request.headers.get('x-aglit-encrypted') !== '1' ||
      request.headers.get('content-type') !== 'application/json')) return deny('owner_ssh_shape');

  try {
    // A relay-only source needs the signed enrollment handshake and catalog before a mount.
    const hostedControl = (bootstrap || catalog || projectTunnel || ownerTunnel) && usesHostedPeerControl(env, targetId);
    if (!hostedControl && !permitsPrivateSshTransport(env, targetId)) return deny('private_transport');
    const version = request.headers.get('x-aglit-request-version');
    const timestamp = request.headers.get('x-aglit-request-timestamp');
    const nonce = request.headers.get('x-aglit-request-nonce');
    const signature = request.headers.get('x-aglit-request-signature');
    const sessionToken = relay ? nonce : request.headers.get(bootstrap ? 'x-aglit-bootstrap-nonce' : 'x-aglit-remote-session');
    if (version !== '2' || !timestamp || !nonce || !signature || !sessionToken) return deny('proof_missing');
    if (bootstrap && nonce !== sessionToken) return deny('bootstrap_nonce');
    requestProofExpiry(timestamp);
    const [source, target] = await enrolledComputerIdentities(env, [computerId, targetId], { requireEnabled: true });
    if (!source) return deny('source_not_enrolled');
    if (!target) return deny('target_not_enrolled');
    if (source.ownerUserId !== ownerId) return deny('source_other_account');
    if (ownerTunnel && target.ownerUserId !== ownerId) return deny('target_other_account');
    // Keep cross-account access opt-in even if more same-owner routes are added.
    // The signature below covers the original path and query, including projectOnly.
    const teammate = target.ownerUserId !== ownerId &&
      (bootstrap || providerSync || employeeRoute || catalog || projectTunnel);
    if (target.ownerUserId !== ownerId && !teammate) return deny('target_other_account');
    if ((!bootstrap && !catalog && !providerSync && !projectTunnel && !ownerTunnel && !employeeRoute) ||
        request.method !== (agentList || presentation || relay ? 'GET' : 'POST') ||
        (!relay && request.headers.has('upgrade')) ||
        query.get('deviceId') !== targetId ||
        (bootstrap && request.headers.get('x-aglit-bootstrap-version') !== '2')) return deny('route_or_method');
    const keys = ['deviceId', ...(projectTunnel ? ['projectOnly'] : []), ...(agentToolEmployee || presentation ? ['employeeId'] : [])];
    if ([...query.keys()].length !== keys.length || keys.some(key => !query.get(key))) return deny('query_shape');
    if (agentToolEmployee && decodeURIComponent(agentToolEmployee) !== query.get('employeeId')) return deny('employee_mismatch');
    let teamRefusal = 'no_shared_team';
    const refused = (reason: string) => { teamRefusal = reason; };
    if (teammate) refused('team_other_account');
    if (!await (teammate ? teamExtension()?.relay.teammateDeviceTeam(env, source, target, refused)
      : currentSharedDeviceTeam(env, source, target, refused)))
      return deny(teamRefusal);
    let body = {};
    if (agentList || presentation || relay) {
      if (request.body) return deny('body_unexpected');
    } else {
      const reader = request.clone().body?.getReader();
      if (!reader) return deny('body_missing');
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if ((size += value.byteLength) > (employeeRoute ? 1024 : 128) * 1024) return deny('body_too_large');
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
          return deny('bootstrap_body');
      } else if (providerSync || ownerTunnel) {
        if (!isRemoteSessionEncryptedPayload(input) || Object.keys(input).length !== 4 ||
            !input.nonce || !input.ciphertext) return deny(ownerTunnel ? 'owner_ssh_body' : 'provider_sync_body');
      } else if (input._aglitEncrypted !== true) return deny('body_not_encrypted');
      body = input;
    }
    const data = await remoteRequestProofData(body, nonce, {
      version, timestamp, method: request.method, path: url.pathname + url.search, sessionToken,
    });
    return verify('RSA-SHA256', Buffer.from(data), source.publicKey, Buffer.from(signature, 'base64')) || deny('signature');
  } catch (error) { return deny('error: ' + (error instanceof Error ? error.message : String(error)).slice(0, 120)); }
}

export function isRetiredFolderExchange(path: string): boolean {
  let normalized = path.split('?')[0].replace(/\/+$/, '');
  for (let depth = 0; depth < 3; depth++) {
    if (/^\/(?:remote-access\/api\/)?(?:agents\/[^/]+\/folder-sync|folder-sync\/groups\/[^/]+)\/exchange$/i.test(normalized)) return true;
    try { const decoded = decodeURIComponent(normalized); if (decoded === normalized) break; normalized = decoded; }
    catch { break; }
  }
  return false;
}
