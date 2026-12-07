import type { DurableObjectNamespace, Response as WorkerResponse } from '@cloudflare/workers-types';
import frames from '../../../../host-setup-shared/src/remote-relay/http-frames.cjs';
import { enrolledComputerIdentity, type ComputerIdentityEnv } from '../computer-identity';
import { forwardRelayHttpRequest, forwardRelayWebSocket } from './hosted-relay-http';

export const HOSTED_RELAY_PROTOCOL = frames.PROTOCOL;

export type HostedRelayBindings = {
  AGLIT_HOSTED_RELAY?: DurableObjectNamespace;
  /** Optional allow-list for self-hosted operators. Absent means every device. */
  AGLIT_PRIVATE_DEVICE_ROUTES?: { relayDeviceIds?: string[] };
};

export type HostedRelayEnv = ComputerIdentityEnv & HostedRelayBindings;

/** A deployment that binds the shared relay routes its devices through it. */
export function hostedRelaySelected(env: HostedRelayBindings, deviceId: string): boolean {
  if (!env.AGLIT_HOSTED_RELAY || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId)) return false;
  const only = env.AGLIT_PRIVATE_DEVICE_ROUTES?.relayDeviceIds;
  return !only?.length || only.includes(deviceId);
}

async function openRelay(
  env: HostedRelayBindings,
  deviceId: string,
  ownerUserId: string,
  fingerprint: string,
  path: '/connect' | '/request' | '/probe',
  nonce?: string,
): Promise<WorkerResponse> {
  const namespace = env.AGLIT_HOSTED_RELAY;
  if (!namespace) return new Response(null, { status: 503 }) as unknown as WorkerResponse;
  const stub = namespace.get(namespace.idFromName(deviceId));
  const headers = new Headers({ 'x-aglit-relay-owner': ownerUserId, 'x-aglit-relay-fingerprint': fingerprint });
  if (path !== '/probe') headers.set('Upgrade', 'websocket');
  if (nonce) headers.set('x-aglit-relay-nonce', nonce);
  return stub.fetch('https://relay.internal' + path, { headers });
}

export async function connectHostedRelay(env: HostedRelayBindings, deviceId: string, ownerUserId: string,
  fingerprint: string, nonce: string, upgrade: boolean) {
  if (!hostedRelaySelected(env, deviceId)) return new Response(null, { status: 403 });
  return await openRelay(env, deviceId, ownerUserId, fingerprint, upgrade ? '/connect' : '/probe', nonce) as unknown as Response;
}

/** Only verified owner registration and removal may update the relay's live enrollment. */
export async function updateHostedRelayEnrollment(env: HostedRelayBindings, deviceId: string, ownerUserId: string,
  fingerprint: string | null): Promise<void> {
  if (!hostedRelaySelected(env, deviceId)) return;
  const namespace = env.AGLIT_HOSTED_RELAY;
  if (!namespace) throw Error('Selected device relay is unavailable');
  const stub = namespace.get(namespace.idFromName(deviceId));
  const response = await stub.fetch('https://relay.internal/enrollment', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ownerUserId, fingerprint }),
  });
  if (response.status !== 204) throw Error('Could not update the selected device relay enrollment');
}

export async function fetchHostedRelay(env: HostedRelayEnv, deviceId: string, request: Request): Promise<Response> {
  // The outer caller has already authorized the request. Recheck that the
  // socket still belongs to the current enrollment before sending any bytes.
  const identity = await enrolledComputerIdentity(env, deviceId, { requireEnabled: true });
  if (!identity) return new Response(null, { status: 403 });
  const connection = await openRelay(env, deviceId, identity.ownerUserId, identity.publicKeyFingerprint, '/request');
  if (!connection.webSocket) return connection as unknown as Response;
  return request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
    ? forwardRelayWebSocket(request, connection.webSocket)
    : forwardRelayHttpRequest(request, connection.webSocket);
}
