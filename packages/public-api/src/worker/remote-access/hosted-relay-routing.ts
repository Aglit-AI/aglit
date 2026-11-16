import type { DurableObjectNamespace, Response as WorkerResponse } from '@cloudflare/workers-types';
import frames from '../../../../host-setup-shared/src/remote-relay/http-frames.cjs';
import { enrolledComputerIdentity, type ComputerIdentityEnv } from '../computer-identity';
import { forwardRelayHttpRequest } from './hosted-relay-http';

export const HOSTED_RELAY_PROTOCOL = frames.PROTOCOL;

export type HostedRelayEnv = ComputerIdentityEnv & {
  AGLIT_HOSTED_RELAY?: DurableObjectNamespace;
  AGLIT_HOSTED_RELAY_DEVICE_IDS?: string;
};

export function hostedRelaySelected(env: HostedRelayEnv, deviceId: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId) &&
    (env.AGLIT_HOSTED_RELAY_DEVICE_IDS?.split(',').includes(deviceId) ?? false);
}

async function openRelay(
  env: HostedRelayEnv,
  deviceId: string,
  fingerprint: string,
  path: '/connect' | '/request',
  nonce?: string,
): Promise<WorkerResponse> {
  const namespace = env.AGLIT_HOSTED_RELAY;
  if (!namespace) return new Response(null, { status: 503 }) as unknown as WorkerResponse;
  const stub = namespace.get(namespace.idFromName(deviceId));
  const headers = new Headers({ Upgrade: 'websocket', 'x-aglit-relay-fingerprint': fingerprint });
  if (nonce) headers.set('x-aglit-relay-nonce', nonce);
  return stub.fetch('https://relay.internal' + path, { headers });
}

export async function connectHostedRelay(env: HostedRelayEnv, deviceId: string, fingerprint: string, nonce: string) {
  if (!hostedRelaySelected(env, deviceId)) return new Response(null, { status: 403 });
  return await openRelay(env, deviceId, fingerprint, '/connect', nonce) as unknown as Response;
}

export async function fetchHostedRelay(env: HostedRelayEnv, deviceId: string, request: Request): Promise<Response> {
  // The outer caller has already authorized the request. Recheck that the
  // socket still belongs to the current enrollment before sending any bytes.
  const identity = await enrolledComputerIdentity(env, deviceId, { requireEnabled: true });
  if (!identity) return new Response(null, { status: 403 });
  const connection = await openRelay(env, deviceId, identity.publicKeyFingerprint, '/request');
  return connection.webSocket
    ? forwardRelayHttpRequest(request, connection.webSocket)
    : connection as unknown as Response;
}
