import { AsyncLocalStorage } from 'node:async_hooks';
import type { MiddlewareHandler } from 'hono';
import type { KVNamespace } from '@cloudflare/workers-types';
import { inChannelSocket } from './remote-access/channel-session-hold';

const READ_BINDINGS = new Set(['SCOPED_REMOTE_DEVICES', 'USER_REGISTRY', 'USER_TUNNELS']);
const BINDINGS = [...READ_BINDINGS, 'USER_SESSIONS'];
const PREFIXES = new Set(['workspace-device', 'user', 'user_public', 'company-membership',
  'company-membership-index', 'aglit-reference-by-id', 'session-token', 'session-revoke', 'remote-session-device', 'device-session-token', 'challenge-device',
  'email-session-refresh', 'remote-desktop-realtime-session', 'remote-desktop-realtime-scope', 'remote-desktop-realtime-scope-state',
  'remote-desktop-realtime-source-scope', 'remote-desktop-realtime-source-active', 'email-login']);
type Operation = 'get' | 'getWithMetadata' | 'put' | 'delete' | 'list';
type ReadCache = Map<string, Promise<unknown>>;
type Scope = {
  reads: Map<object, ReadCache>;
  counts: Map<string, number>;
  closed: boolean;
  dev: boolean;
  deviceChecks?: WeakMap<object, Map<string, Promise<string | null>>>;
  deviceTeams: Map<string, unknown[]>;
};
// Development only: Dev's KV runs on one loaded Mac and its reads fail under load,
// which every request's device authorization turned into authorization_unavailable.
// There, a read is served from the last value this process saw and refreshed in
// the background; it is re-read after 15 s and reused for at most 5 minutes, and
// any write to the binding clears it. Staging and Production keep fresh reads.
type DevEntry = { value: unknown; at: number; refreshing?: boolean };
const DEV_FRESH_MS = 15_000, DEV_MAX_AGE_MS = 5 * 60_000, DEV_ENTRIES = 2_000;
const devReads = new WeakMap<object, Map<string, DevEntry>>();
const scopes = new AsyncLocalStorage<Scope>();

/** Counts one call to an account object (team directory, team policy) against the request that
 * made it, so the sampled request log shows which routes cause Durable Object load. */
export function countRequestCall(label: string): void {
  const scope = scopes.getStore();
  if (scope && !scope.closed) scope.counts.set(label, (scope.counts.get(label) ?? 0) + 1);
}
// A route template for the sampled log: every segment that could identify someone is dropped.
const routeTemplate = (method: string, path: string) => (method + ' ' + path.split('/')
  .map(part => /^[a-z][a-z-]{0,30}$/.test(part) || part === '' ? part : ':id').join('/')).slice(0, 120);

/** A computer's teams arrive in the same directory call as its transfer check. Later lookups for
 * that computer in the same request use them; any directory change in the request drops them. */
export function rememberRequestDeviceTeams(deviceId: string, teams: unknown[]): void {
  const scope = scopes.getStore();
  if (scope && !scope.closed && scope.deviceTeams.size < 16) scope.deviceTeams.set(deviceId, teams);
}
export function requestDeviceTeams<T>(deviceId: string): T[] | undefined {
  const scope = scopes.getStore();
  return scope && !scope.closed ? scope.deviceTeams.get(deviceId) as T[] | undefined : undefined;
}
export function forgetRequestDeviceTeams(): void {
  scopes.getStore()?.deviceTeams.clear();
}

/** Eligible requests share one check for the same enrollment within that request. */
export function readRequestDeviceCheck(
  namespace: object, key: string, read: () => Promise<string | null>
): Promise<string | null> {
  const scope = scopes.getStore();
  const shared = scope && !scope.closed ? scope.deviceChecks : undefined;
  if (!shared) return read();
  let checks = shared.get(namespace);
  if (!checks) shared.set(namespace, checks = new Map());
  const existing = checks.get(key);
  if (existing) return existing;
  const pending = read();
  checks.set(key, pending);
  return pending;
}
// Stable wrapper identity preserves the existing auth/profile isolate caches. Values
// live only in AsyncLocalStorage for one request, never across principals or requests.
const wrappers = new WeakMap<object, Map<string, KVNamespace>>();
const wrappedBindings = new WeakMap<object, string>();

function count(scope: Scope, binding: string, operation: string, key: unknown): void {
  const prefix = typeof key === 'string' ? key.split(':', 1)[0] : '';
  const label = [binding, operation, PREFIXES.has(prefix) ? prefix : 'other'].join('/');
  scope.counts.set(label, (scope.counts.get(label) ?? 0) + 1);
}
function bindingWrapper(kv: KVNamespace, binding: string): KVNamespace {
  if (wrappedBindings.get(kv) === binding) return kv;
  let byName = wrappers.get(kv);
  if (!byName) wrappers.set(kv, byName = new Map());
  const existing = byName.get(binding); if (existing) return existing;
  const wrapped = new Proxy(kv, { get(target, property) {
    const original = Reflect.get(target, property, target);
    if (typeof original !== 'function') return original;
    if (!['get', 'getWithMetadata', 'put', 'delete', 'list'].includes(String(property))) return original.bind(target);
    return async (...args: unknown[]) => {
      const scope = scopes.getStore(), operation = property as Operation;
      if (!scope || scope.closed) return Reflect.apply(original, target, args);
      let cache = scope.reads.get(wrapped);
      if (!cache) scope.reads.set(wrapped, cache = new Map());
      // Mutations invalidate both before and after I/O; a racing older fill must
      // never overwrite a subsequent read's result, including after write failure.
      if (operation === 'put' || operation === 'delete') {
        devReads.get(wrapped)?.clear();
        cache.clear(); count(scope, binding, operation, args[0]);
        try { return await Reflect.apply(original, target, args); } finally { cache.clear(); }
      }
      const options = args[1];
      const type = options === undefined ? 'text' : typeof options === 'string' ? options :
        options && typeof options === 'object' ? (options as { type?: string }).type ?? 'text' : '';
      const simple = options === undefined || typeof options === 'string' ||
        options && typeof options === 'object' && Object.keys(options).every(key => key === 'type' || key === 'cacheTtl' || key === 'cacheTtlBypass');
      // Streams and metadata-bearing reads retain the original one-shot behavior.
      if (operation !== 'get' || !READ_BINDINGS.has(binding) || !simple || !['text','json'].includes(type)) {
        count(scope, binding, operation, args[0]); return Reflect.apply(original, target, args);
      }
      // One fetch per key and freshness class serves both text and JSON readers:
      // authorization and identity checks re-read the same device record within a
      // request (several times per device on list routes). Fresh (cacheTtlBypass)
      // reads never reuse an edge-cached read; nothing outlives the request.
      const freshness = typeof options === 'object' && options
        ? (options as { cacheTtlBypass?: unknown }).cacheTtlBypass ? 'bypass' : (options as { cacheTtl?: number }).cacheTtl ?? null : null;
      const textArgs = [args[0], typeof options === 'object' && options ? { ...options, type: 'text' } : 'text'];
      const decode = (raw: unknown) => type === 'json' && typeof raw === 'string' ? JSON.parse(raw) : raw;
      const key = JSON.stringify([args[0], freshness]);
      if (scope.dev) {
        let shared = devReads.get(wrapped);
        if (!shared) devReads.set(wrapped, shared = new Map());
        const store = (value: unknown) => {
          const size = typeof value === 'string' ? value.length : JSON.stringify(value)?.length ?? 0;
          if (size > 65536) return;
          if (shared!.size >= DEV_ENTRIES) shared!.clear();
          shared!.set(key, { value, at: Date.now() });
        };
        const read = () => { count(scope, binding, operation, args[0]); return Promise.resolve(Reflect.apply(original, target, textArgs)); };
        const hit = shared.get(key), age = hit ? Date.now() - hit.at : Infinity;
        if (hit && age < DEV_MAX_AGE_MS) {
          if (age >= DEV_FRESH_MS && !hit.refreshing) {
            hit.refreshing = true;
            void read().then(store, () => { hit.refreshing = false; });
          }
          return decode(hit.value);
        }
        const value = await read(); store(value);
        return decode(value);
      }
      let pending = cache.get(key);
      if (!pending) {
        count(scope, binding, operation, args[0]);
        pending = Promise.resolve().then(() => Reflect.apply(original, target, textArgs));
        if (cache.size < 64) {
          cache.set(key, pending);
          const entry = pending;
          void pending.then(value => {
            const size = typeof value === 'string' ? value.length : JSON.stringify(value)?.length ?? 0;
            if (size > 65536 && cache!.get(key) === entry) cache!.delete(key);
          }, () => { if (cache!.get(key) === entry) cache!.delete(key); });
        }
      } else count(scope, binding, 'deduplicated', args[0]);
      return decode(await pending);
    };
  } }) as KVNamespace;
  byName.set(binding, wrapped); wrappedBindings.set(wrapped, binding); return wrapped;
}

/** No authorization TTL outside development: each HTTP request starts with a fresh authoritative read,
 * and repeated reads of one key inside that request share it. */
export const requestKvMiddleware = (): MiddlewareHandler => async (c, next) => {
  if (scopes.getStore() && !scopes.getStore()!.closed) return next();
  const sharesDeviceCheckReads =
    // Signed roster reads check the source and each authorized device more
    // than once. Share only identical transfer checks within this request.
    (c.req.method === 'GET' && (c.req.path === '/api/users/me/devices' ||
      /^\/remote-access\/api\/teams\/[A-Za-z0-9._:-]{1,128}\/(membership|removed-members)$/.test(c.req.path))) ||
    // Peer proof, target authorization and private routing check the same
    // enrollment. Only share matching owner, device and fingerprint in this dispatch.
    (c.req.method === 'POST' && (c.req.path === '/remote-access/api/folder-sync/catalog' ||
      c.req.path === '/remote-access/api/models/provider-accounts/sync' ||
      /^\/remote-access\/api\/agents\/[^/]+\/tools\/execute$/.test(c.req.path))) ||
    (c.req.method === 'GET' && (c.req.path === '/remote-access/api/agents' ||
      /^\/remote-access\/api\/chats(?:\/|$)/.test(c.req.path))) ||
    // Device authentication and team membership read the same enrollment.
    // Share its transfer lookup only for this catalog read or inference request.
    (c.req.path === '/api/models/team-pool' && (c.req.method === 'GET' || c.req.method === 'POST')) ||
    // Tunnel registration writes connector metadata and leaves enrollment untouched.
    (c.req.method === 'POST' && c.req.path === '/api/subdomains/register-device') ||
    c.req.path === '/remote-access/api/auth/session' ||
    /^\/remote-access\/api\/chats\/(?:[^/]+\/)?remote-desktop\/webrtc(?:\/|$)/.test(c.req.path);
  const scope: Scope = {
    reads: new Map(),
    counts: new Map(),
    closed: false,
    dev: c.env?.ENVIRONMENT === 'development',
    deviceTeams: new Map(),
    ...(sharesDeviceCheckReads ? { deviceChecks: new WeakMap() } : {}),
  };
  const env = { ...c.env };
  for (const name of BINDINGS) if (env[name]) env[name] = bindingWrapper(env[name], name);
  c.env = env;
  return scopes.run(scope, async () => {
    try { await next(); } finally {
      scope.closed = true;
      const writes = [...scope.counts.keys()].some(key => key.includes('/put/'));
      const objectCalls = [...scope.counts.keys()].some(key => key.startsWith('TEAM_'));
      const sampleRate = writes || objectCalls ? 0.1 : 0.01;
      if (scope.counts.size && Math.random() < sampleRate) {
        // Fixed labels and a route template only: never keys, values, tokens, user IDs, emails or URLs.
        console.warn('[CloudflareKVRequest]', JSON.stringify({ sampleRate, route: routeTemplate(c.req.method, c.req.path),
          channel: inChannelSocket() || undefined, operations: Object.fromEntries(scope.counts) }));
      }
      scope.reads.clear();
    }
  });
};
