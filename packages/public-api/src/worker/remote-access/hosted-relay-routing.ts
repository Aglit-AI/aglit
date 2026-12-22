import type { DurableObjectNamespace, Response as WorkerResponse } from '@cloudflare/workers-types';
import frames from '../../../../host-setup-shared/src/remote-relay/http-frames.cjs';
import flow from '../../../../host-setup-shared/src/remote-relay/http-flow.cjs';
import { enrolledComputerIdentity, type ComputerIdentityEnv } from '../computer-identity';
import { forwardRelayHttpRequest, forwardRelayWebSocket } from './hosted-relay-http';

export const HOSTED_RELAY_PROTOCOL = frames.PROTOCOL;

export type HostedRelayBindings = {
  AGLIT_HOSTED_RELAY?: DurableObjectNamespace;
  AGLIT_PRIVATE_DEVICE_ROUTES?: {
    ports?: Record<string, number>;
    relayDeviceIds?: string[];
    relayFallback?: { tunnelDeviceIds: string[] };
  };
};

export type HostedRelayEnv = ComputerIdentityEnv & HostedRelayBindings;

export function hostedRelaySelected(env: HostedRelayBindings, deviceId: string): boolean {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId)) return false;
  const routes = env.AGLIT_PRIVATE_DEVICE_ROUTES;
  return routes?.relayDeviceIds?.includes(deviceId) === true ||
    routes?.relayFallback?.tunnelDeviceIds.includes(deviceId) === false;
}

async function openRelay(
  env: HostedRelayBindings,
  deviceId: string,
  ownerUserId: string,
  fingerprint: string,
  path: '/connect' | '/request' | '/probe',
  nonce?: string,
  window?: string,
): Promise<WorkerResponse> {
  const namespace = env.AGLIT_HOSTED_RELAY;
  if (!namespace) return new Response(null, { status: 503 }) as unknown as WorkerResponse;
  const stub = namespace.get(namespace.idFromName(deviceId));
  const headers = new Headers({ 'x-aglit-relay-owner': ownerUserId, 'x-aglit-relay-fingerprint': fingerprint });
  if (path !== '/probe') headers.set('Upgrade', 'websocket');
  if (nonce) headers.set('x-aglit-relay-nonce', nonce);
  if (window) headers.set(flow.WINDOW_HEADER, window);
  return stub.fetch('https://relay.internal' + path, { headers });
}

/**
 * With relay-by-default, a computer that still has a private tunnel port may also connect through
 * the shared relay: Desktop 5.0.24960 and later reach Aglit only through it. Requests to such a
 * computer prefer a live relay connection and fall back to its tunnel when none is held.
 */
export function hostedRelayAllowed(env: HostedRelayBindings, deviceId: string): boolean {
  if (hostedRelaySelected(env, deviceId)) return true;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId)) return false;
  return env.AGLIT_PRIVATE_DEVICE_ROUTES?.relayFallback?.tunnelDeviceIds.includes(deviceId) === true;
}

export async function connectHostedRelay(env: HostedRelayEnv, deviceId: string, ownerUserId: string,
  fingerprint: string, nonce: string, upgrade: boolean, window?: string) {
  if (!hostedRelayAllowed(env, deviceId)) return new Response(null, { status: 403 });
  if (!hostedRelaySelected(env, deviceId)) {
    // A tunnel computer's relay was never given its enrollment at registration. Record the
    // current verified enrollment first; an unchanged enrollment leaves the relay untouched.
    const identity = await enrolledComputerIdentity(env, deviceId, { requireEnabled: true });
    if (!identity || identity.ownerUserId !== ownerUserId || identity.publicKeyFingerprint !== fingerprint)
      return new Response(null, { status: 403 });
    await putRelayEnrollment(env, deviceId, ownerUserId, fingerprint);
  }
  return await openRelay(env, deviceId, ownerUserId, fingerprint, upgrade ? '/connect' : '/probe', nonce, window) as unknown as Response;
}

/** Whether the computer's Desktop holds its shared-relay socket right now. A relay
 * computer is reachable while it does, whatever its last presence write. */
export async function hostedRelayDesktopConnected(env: HostedRelayBindings, deviceId: string): Promise<boolean> {
  if (!hostedRelayAllowed(env, deviceId)) return false;
  const namespace = env.AGLIT_HOSTED_RELAY;
  if (!namespace) return false;
  const response = await namespace.get(namespace.idFromName(deviceId)).fetch('https://relay.internal/presence');
  if (!response.ok) return false;
  return ((await response.json()) as { connected?: unknown }).connected === true;
}

/** Only verified owner registration and removal may update the relay's live enrollment. */
export async function updateHostedRelayEnrollment(env: HostedRelayBindings, deviceId: string, ownerUserId: string,
  fingerprint: string | null): Promise<void> {
  if (!hostedRelayAllowed(env, deviceId)) return;
  await putRelayEnrollment(env, deviceId, ownerUserId, fingerprint);
}

async function putRelayEnrollment(env: HostedRelayBindings, deviceId: string, ownerUserId: string,
  fingerprint: string | null): Promise<void> {
  const namespace = env.AGLIT_HOSTED_RELAY;
  if (!namespace) throw Error('Selected device relay is unavailable');
  const stub = namespace.get(namespace.idFromName(deviceId));
  const response = await stub.fetch('https://relay.internal/enrollment', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ownerUserId, fingerprint }),
  });
  if (response.status !== 204) throw Error('Could not update the selected device relay enrollment');
}

export async function fetchHostedRelay(env: HostedRelayEnv, deviceId: string, request: Request): Promise<Response> {
  return await fetchHostedRelayIfConnected(env, deviceId, request, false) as Response;
}

/** With optional set, returns null instead of a failure when no Desktop holds the relay. */
export async function fetchHostedRelayIfConnected(env: HostedRelayEnv, deviceId: string, request: Request,
  optional: boolean): Promise<Response | null> {
  // The outer caller has already authorized the request. Recheck that the
  // socket still belongs to the current enrollment before sending any bytes.
  const identity = await enrolledComputerIdentity(env, deviceId, { requireEnabled: true });
  if (!identity) return optional ? null : new Response(null, { status: 403 });
  const connection = await openRelay(env, deviceId, identity.ownerUserId, identity.publicKeyFingerprint, '/request');
  if (!connection.webSocket) return optional ? null : connection as unknown as Response;
  return request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
    ? forwardRelayWebSocket(request, connection.webSocket)
    : forwardRelayHttpRequest(request, connection.webSocket, flow.relayWindow(connection.headers.get(flow.WINDOW_HEADER)));
}
