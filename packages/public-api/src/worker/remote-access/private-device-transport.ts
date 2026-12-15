import type { KVNamespace } from '@cloudflare/workers-types';
import { enrolledComputerIdentity, type ComputerIdentity } from '../computer-identity';
import { fetchHostedRelay, fetchHostedRelayIfConnected, hostedRelayAllowed, hostedRelaySelected, type HostedRelayEnv } from './hosted-relay-routing';

/** Private routing is transport only; callers must authorize the device first. */
export type PrivateDeviceTransportEnv = HostedRelayEnv & {
  ENVIRONMENT?: string;
  AGLIT_DEPLOYMENT_MODE?: string;
  AGLIT_REVERSE_RELAY?: { fetch(request: Request): Promise<Response> };
  AGLIT_DEVICE_TRANSPORT?: string;
  AGLIT_DEVICE_TRANSPORT_PROVIDER?: 'relay' | 'cloudflare' | 'tailscale' | 'custom';
  AGLIT_TAILSCALE_DOMAIN?: string;
  SUBDOMAIN_REGISTRY?: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  DEV_REMOTE_ACCESS_DEVICE_ID?: string;
  DEV_REMOTE_ACCESS_ORIGIN?: string;
  /** Deployment-owned ports, never caller-provided destinations. */
  AGLIT_PRIVATE_DEVICE_PORTS?: Record<string, number>;
  /** Non-production operator configuration only. Verified HTTPS Tailscale Serve origins. */
  AGLIT_DEV_TAILSCALE_ORIGINS?: Record<string, string>;
};

export function developmentTailscaleOrigin(env: PrivateDeviceTransportEnv, deviceId: string): string | null {
  if (env.ENVIRONMENT !== 'development' && env.ENVIRONMENT !== 'staging') return null;
  const routes = env.AGLIT_DEV_TAILSCALE_ORIGINS;
  if (!routes || !Object.prototype.hasOwnProperty.call(routes, deviceId)) return null;
  const url = new URL(routes[deviceId]);
  // TLS protects account headers even if a CGNAT route is misconfigured or the
  // VPN disconnects. Never treat a numeric 100.x address as network attestation.
  // The operator must use tailnet-only Serve, never public Funnel.
  const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
  if (url.protocol !== 'https:' || !new RegExp('^' + label + '\\.' + label + '\\.ts\\.net$').test(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw Error('Verified HTTPS Tailscale Serve route required');
  return url.origin;
}

export function allowedTailscaleRoute(env: PrivateDeviceTransportEnv, value: string): string | null {
  if (env.AGLIT_DEVICE_TRANSPORT_PROVIDER !== 'tailscale' || !env.AGLIT_TAILSCALE_DOMAIN) return null;
  try {
    const url = new URL(value);
    const domain = url.hostname.slice(url.hostname.indexOf('.') + 1);
    const port = env.ENVIRONMENT === 'development' ? '8446' : '9443';
    if (url.origin !== value || url.protocol !== 'https:' || url.username || url.password ||
        !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname) ||
        domain !== env.AGLIT_TAILSCALE_DOMAIN || url.port !== port) return null;
    return url.origin;
  } catch { return null; }
}

export const tailscaleRouteKey = (deviceId: string) => 'private-tailscale-route:' + deviceId;

export async function registeredTailscaleOrigin(
  env: PrivateDeviceTransportEnv,
  deviceId: string,
  enrolledIdentity?: ComputerIdentity,
): Promise<string | null> {
  if (env.AGLIT_DEVICE_TRANSPORT_PROVIDER !== 'tailscale' ||
      (enrolledIdentity && enrolledIdentity.deviceId !== deviceId)) return null;
  const route = await env.SUBDOMAIN_REGISTRY?.get<{origin: string; fingerprint: string}>(tailscaleRouteKey(deviceId), 'json');
  if (!route) return null;
  const origin = allowedTailscaleRoute(env, route.origin);
  if (!origin) return null;
  const identity = enrolledIdentity ?? await enrolledComputerIdentity(env, deviceId, {requireEnabled: true});
  return identity && identity.publicKeyFingerprint === route.fingerprint ? origin : null;
}

export function permitsPrivateSshTransport(env: PrivateDeviceTransportEnv, deviceId: string): boolean {
  if (hostedRelaySelected(env, deviceId)) return false;
  if (env.AGLIT_DEVICE_TRANSPORT_PROVIDER === 'tailscale' && env.AGLIT_TAILSCALE_DOMAIN) return true;
  if (env.ENVIRONMENT === 'development' || env.ENVIRONMENT === 'staging') return developmentTailscaleOrigin(env, deviceId) !== null;
  return env.ENVIRONMENT === 'production' && usesPrivateDeviceTransport(env);
}

export const privateDeviceBindingName = (deviceId: string): string => {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId)) {
    throw new Error('Invalid private device identity');
  }
  return `DEVICE_VPC_${deviceId.toUpperCase().replace(/-/g, '_')}`;
};

export const usesPrivateDeviceTransport = (env: PrivateDeviceTransportEnv): boolean => {
  if(env.AGLIT_DEPLOYMENT_MODE==='self-hosted'&&env.AGLIT_REVERSE_RELAY)return false;
  const mode = env.AGLIT_DEVICE_TRANSPORT;
  if (mode && mode !== 'private' && mode !== 'public') {
    throw new Error('Invalid device transport configuration');
  }
  if ((env.ENVIRONMENT === 'production' || env.ENVIRONMENT === 'staging') && mode === 'public' && env.AGLIT_DEPLOYMENT_MODE !== 'self-hosted') {
    throw new Error('Public device transport is disabled in production and staging');
  }
  return mode === 'private' || (!mode && (env.ENVIRONMENT === 'production' || env.ENVIRONMENT === 'staging'));
};

export const privateDevicePort = (env: PrivateDeviceTransportEnv, deviceId: string): number => {
  const name = privateDeviceBindingName(deviceId);
  const binding = (env as Record<string, unknown>)[name] as { fetch?: unknown } | undefined;
  const ports = env.AGLIT_PRIVATE_DEVICE_ROUTES?.ports ?? env.AGLIT_PRIVATE_DEVICE_PORTS;
  const port = ports && Object.prototype.hasOwnProperty.call(ports, deviceId) ? ports[deviceId] : undefined;
  if (typeof binding?.fetch !== 'function' || !Number.isInteger(port) || port! < 1 || port! > 65535) {
    throw new Error('Private device transport is not configured');
  }
  return port!;
};

/** Preserve the exact local route already selected after device authorization.
 * Other devices, origins and environments retain their configured transport. */
function isConfiguredLocalDevelopmentRequest(env: PrivateDeviceTransportEnv, deviceId: string, request: Request): boolean {
  const localDevice = env.DEV_REMOTE_ACCESS_DEVICE_ID?.trim();
  if (env.ENVIRONMENT !== 'development' || !localDevice || deviceId !== localDevice ||
      !env.DEV_REMOTE_ACCESS_ORIGIN?.trim()) return false;
  try {
    const configured = new URL(env.DEV_REMOTE_ACCESS_ORIGIN.trim());
    const destination = new URL(request.url);
    return configured.protocol === 'http:' && configured.hostname === '127.0.0.1' &&
      Boolean(configured.port) && configured.pathname === '/' && !configured.search &&
      !configured.hash && !configured.username && !configured.password &&
      !destination.username && !destination.password && destination.origin === configured.origin;
  } catch { return false; }
}

type RelaySocket = {
  readyState: number; protocol?: string; binaryType?: string;
  accept?(): void; send(data: unknown): void; close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: {data?: unknown; code?: number; reason?: string}) => void): void;
};
const UPGRADE_HOP_HEADERS = /^(?:host|connection|upgrade|content-length|sec-websocket-(?:key|version|extensions|protocol))$/i;

/** Self-hosted runtimes send fetch through undici, which refuses Upgrade requests, so a
 * device WebSocket is opened as a client and handed back as a pair endpoint. Same URL,
 * signed headers and offered subprotocols as the fetch it replaces; frames pass unchanged. */
async function fetchSelfHostedWebSocket(request: Request): Promise<Response> {
  const runtime = globalThis as unknown as {
    WebSocket: new (url: string, init: {protocols: string[]; headers: Record<string, string>}) => RelaySocket;
    WebSocketPair: new () => Record<0 | 1, RelaySocket>;
  };
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => { if (!UPGRADE_HOP_HEADERS.test(name)) headers[name] = value; });
  const protocols = (request.headers.get('sec-websocket-protocol') ?? '').split(',').map(value => value.trim()).filter(Boolean);
  const url = new URL(request.url);
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  const pair = new runtime.WebSocketPair();
  const client = pair[0], server = pair[1];
  server.binaryType = 'arraybuffer';
  server.accept?.();
  const upstream = new runtime.WebSocket(url.toString(), {protocols, headers});
  upstream.binaryType = 'arraybuffer';
  const closeBoth = (code?: number, reason?: string) => {
    const detail = reason && new TextEncoder().encode(reason).byteLength <= 123 ? reason : '';
    // The pair accepts server codes, but the native outbound WebSocket rejects
    // 1011 (including our timeout path) before closing. Omit the status there
    // when a peer disconnect cannot be represented by a client close frame.
    if (upstream.readyState < 2) {
      if (code === 1000 || (code !== undefined && code >= 3000 && code <= 4999)) {
        upstream.close(code, detail);
      } else {
        upstream.close();
      }
    }
    if (server.readyState < 2) {
      const valid = code !== undefined && code >= 1000 && code <= 4999 &&
        ![1004, 1005, 1006, 1015].includes(code);
      server.close(valid ? code : 1011, detail);
    }
  };
  server.addEventListener('message', event => { if (upstream.readyState === 1) upstream.send(event.data); });
  upstream.addEventListener('message', event => { if (server.readyState === 1) server.send(event.data); });
  server.addEventListener('close', event => closeBoth(event.code, event.reason));
  upstream.addEventListener('close', event => closeBoth(event.code, event.reason));
  server.addEventListener('error', () => closeBoth(1011));
  upstream.addEventListener('error', () => closeBoth(1011));
  // SSH can send its identification in the same read as the upgrade response.
  // Attach the frame handlers before waiting for the upstream open event.
  const opened = await new Promise<boolean>(resolve => {
    const timer = setTimeout(() => { resolve(false); closeBoth(1011); }, 15_000);
    const settle = (value: boolean) => { clearTimeout(timer); resolve(value); };
    upstream.addEventListener('open', () => settle(true));
    upstream.addEventListener('error', () => settle(false));
    upstream.addEventListener('close', () => settle(false));
  });
  if (!opened) return new Response('Device WebSocket upgrade failed', {status: 502});
  const responseHeaders = new Headers();
  if (upstream.protocol) responseHeaders.set('sec-websocket-protocol', upstream.protocol);
  return new Response(null, {status: 101, webSocket: client, headers: responseHeaders} as ResponseInit);
}

// Both private transports forward the same signed request to their selected origin.
function buildPrivateDeviceRequest(origin: string, request: Request, options?: RequestInit): Request {
  const original = new URL(request.url);
  const destination = new URL(origin);
  destination.pathname = original.pathname;
  destination.search = original.search;

  const upstream = new Request(destination, new Request(request, options));
  const headers = new Headers(upstream.headers);
  headers.delete('host');
  return new Request(upstream, { headers, redirect: 'manual' });
}

type DeviceRequestObservation = { originLookupMs?: number; route?: 'shared-relay' | 'reverse-relay' |
  'local' | 'tailscale' | 'direct-http' | 'private-tunnel' };

/** No public fallback or redirects: a private routing failure stays a failure. */
export const fetchDeviceRequest = async (
  env: PrivateDeviceTransportEnv,
  deviceId: string,
  request: Request,
  options?: RequestInit,
  timing?: DeviceRequestObservation
): Promise<Response> => {
  if (hostedRelaySelected(env, deviceId)) {
    const signal = options?.signal ? AbortSignal.any([request.signal, options.signal]) : request.signal;
    const upstream = new Request(request, { ...options, signal, redirect: 'manual' });
    if (timing) timing.route = 'shared-relay';
    return fetchHostedRelay(env, deviceId, upstream);
  }
  if (hostedRelayAllowed(env, deviceId)) {
    // A relay-only Desktop on a computer that still has a tunnel port: use the relay while it is held.
    const signal = options?.signal ? AbortSignal.any([request.signal, options.signal]) : request.signal;
    const relayed = await fetchHostedRelayIfConnected(env, deviceId,
      new Request(request.clone() as unknown as Request, { ...options, signal, redirect: 'manual' }), true);
    if (relayed) {
      if (timing) timing.route = 'shared-relay';
      return relayed;
    }
  }
  if(env.AGLIT_DEPLOYMENT_MODE==='self-hosted'&&env.AGLIT_REVERSE_RELAY){
    if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId))throw Error('Invalid relay device');
    const upstream=new Request(request,options);
    const url=new URL(upstream.url);url.protocol='https:';url.host='relay.internal';url.port='';
    const headers=new Headers(upstream.headers);headers.delete('host');headers.set('x-aglit-relay-device-id',deviceId);
    if (timing) timing.route = 'reverse-relay';
    return env.AGLIT_REVERSE_RELAY.fetch(new Request(url,new Request(upstream,{headers,redirect:'manual'})));
  }
  if (isConfiguredLocalDevelopmentRequest(env, deviceId, request)) {
    if (timing) timing.route = 'local';
    if (env.AGLIT_DEPLOYMENT_MODE === 'self-hosted' && (options?.headers ? new Headers(options.headers) : request.headers)
      .get('upgrade')?.toLowerCase() === 'websocket') return fetchSelfHostedWebSocket(new Request(request, options));
    return fetch(request, options);
  }
  const lookupStartedAt = timing ? Date.now() : 0;
  const developmentOrigin = await registeredTailscaleOrigin(env, deviceId) ?? developmentTailscaleOrigin(env, deviceId);
  if (timing) timing.originLookupMs = Date.now() - lookupStartedAt;
  if (developmentOrigin) {
    if (timing) timing.route = 'tailscale';
    const proxied = buildPrivateDeviceRequest(developmentOrigin, request, options);
    if (env.AGLIT_DEPLOYMENT_MODE === 'self-hosted' && proxied.headers.get('upgrade')?.toLowerCase() === 'websocket')
      return fetchSelfHostedWebSocket(proxied);
    return fetch(proxied);
  }
  if (env.AGLIT_DEVICE_TRANSPORT_PROVIDER === 'tailscale') throw Error('Private Tailscale device transport is not registered');
  if (!usesPrivateDeviceTransport(env)) {
    if (timing) timing.route = 'direct-http';
    return fetch(request, options);
  }
  const bindingName = privateDeviceBindingName(deviceId);
  const bindings = env as PrivateDeviceTransportEnv & Record<string, unknown>;
  const binding = bindings[bindingName] as { fetch?: typeof fetch } | undefined;
  const port = privateDevicePort(env, deviceId);
  if (timing) timing.route = 'private-tunnel';
  return binding!.fetch!(buildPrivateDeviceRequest(`http://127.0.0.1:${port}`, request, options));
};
