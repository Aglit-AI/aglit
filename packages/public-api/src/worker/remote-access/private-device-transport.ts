import type { KVNamespace } from '@cloudflare/workers-types';
import { enrolledComputerIdentity } from '../computer-identity';
import { fetchHostedRelay, hostedRelaySelected, type HostedRelayEnv } from './hosted-relay-routing';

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

export async function registeredTailscaleOrigin(env: PrivateDeviceTransportEnv, deviceId: string): Promise<string | null> {
  if (env.AGLIT_DEVICE_TRANSPORT_PROVIDER !== 'tailscale') return null;
  const route = await env.SUBDOMAIN_REGISTRY?.get<{origin: string; fingerprint: string}>(tailscaleRouteKey(deviceId), 'json');
  if (!route) return null;
  const origin = allowedTailscaleRoute(env, route.origin);
  if (!origin) return null;
  const identity = await enrolledComputerIdentity(env, deviceId, {requireEnabled: true});
  return identity && identity.publicKeyFingerprint === route.fingerprint ? origin : null;
}

export function permitsPrivateSshTransport(env: PrivateDeviceTransportEnv, deviceId: string): boolean {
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
  const ports = env.AGLIT_PRIVATE_DEVICE_PORTS;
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

/** No public fallback or redirects: a private routing failure stays a failure. */
export const fetchDeviceRequest = async (
  env: PrivateDeviceTransportEnv,
  deviceId: string,
  request: Request,
  options?: RequestInit
): Promise<Response> => {
  if (hostedRelaySelected(env, deviceId) && !request.headers.has('Upgrade')) {
    return fetchHostedRelay(env, deviceId, new Request(request, options));
  }
  if(env.AGLIT_DEPLOYMENT_MODE==='self-hosted'&&env.AGLIT_REVERSE_RELAY){
    if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(deviceId))throw Error('Invalid relay device');
    const upstream=new Request(request,options);
    const url=new URL(upstream.url);url.protocol='https:';url.host='relay.internal';url.port='';
    const headers=new Headers(upstream.headers);headers.delete('host');headers.set('x-aglit-relay-device-id',deviceId);
    return env.AGLIT_REVERSE_RELAY.fetch(new Request(url,new Request(upstream,{headers,redirect:'manual'})));
  }
  if (isConfiguredLocalDevelopmentRequest(env, deviceId, request)) return fetch(request, options);
  const developmentOrigin = await registeredTailscaleOrigin(env, deviceId) ?? developmentTailscaleOrigin(env, deviceId);
  if (developmentOrigin) {
    const original = new URL(request.url);
    const destination = new URL(developmentOrigin);
    destination.pathname = original.pathname;
    destination.search = original.search;
    const upstream = new Request(destination, new Request(request, options));
    const headers = new Headers(upstream.headers); headers.delete('host');
    return fetch(new Request(upstream, { headers, redirect: 'manual' }));
  }
  if (env.AGLIT_DEVICE_TRANSPORT_PROVIDER === 'tailscale') throw Error('Private Tailscale device transport is not registered');
  if (!usesPrivateDeviceTransport(env)) return fetch(request, options);
  const bindingName = privateDeviceBindingName(deviceId);
  const bindings = env as PrivateDeviceTransportEnv & Record<string, unknown>;
  const binding = bindings[bindingName] as { fetch?: typeof fetch } | undefined;
  const port = privateDevicePort(env, deviceId);
  const destination = new URL(request.url);
  destination.protocol = 'http:';
  destination.hostname = '127.0.0.1';
  destination.port = String(port);
  destination.username = '';
  destination.password = '';
  // Preserve the signed path, body, upgrade headers and cancellation signal.
  const upstream = new Request(destination, new Request(request, options));
  const headers = new Headers(upstream.headers);
  headers.delete('host');
  return binding!.fetch!(new Request(upstream, { headers, redirect: 'manual' }));
};
