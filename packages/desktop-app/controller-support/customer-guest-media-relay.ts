import net from 'node:net';
import os from 'node:os';
import {spawn, type ChildProcess} from 'node:child_process';
import {runCustomerGuestCommand} from './customer-mac-guest-provisioning';

/**
 * On-demand TCP forwarder from the physical host's private LAN and tailnet
 * addresses to the NAT'd guest's own TURN listener (guest:3478).
 *
 * Host stays a byte mover: it never sees or checks credentials. The guest's
 * TURN server issues and verifies every credential and peer permission. Host
 * only checks STUN framing on the first message, watches for the guest's own
 * Allocate success response, and enforces timeouts and connection limits.
 *
 * Listeners exist only while the guest reports an active stream session; an
 * idle Host has no open port.
 */
const GUEST_TURN_PORT = 3478;
const MAX_GLOBAL = 32;
const MAX_PER_SOURCE = 8;
const RATE_WINDOW_MS = 60_000;
const RATE_PER_SOURCE = 30;
const FAIL_WINDOW_MS = 5 * 60_000;
const FAILS_BEFORE_BLOCK = 5;
const BLOCK_MS = 10 * 60_000;
const FIRST_MESSAGE_MS = 5_000;
const AUTH_DEADLINE_MS = 10_000;
const IDLE_MS = 60_000;
const MAX_FIRST_MESSAGE = 1024;
const MAX_PREAUTH_BYTES = 16 * 1024;
const RECONCILE_MS = 60_000;
const RECORD_VALIDITY_MS = 2 * 60_000;
const MAX_DEMAND_AHEAD_MS = 5 * 60_000;
const WATCH_RETRY_MS = 5_000;
const STUN_COOKIE = 0x2112a442;
// First message from a viewer: Binding or Allocate request only.
const ALLOWED_FIRST_TYPES = new Set([0x0001, 0x0003]);
const ALLOCATE_SUCCESS = 0x0103;

const ipv4Value = (ip: string) => ip.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
const inRange = (address: string, base: string, bits: number): boolean => {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((ipv4Value(address) & mask) >>> 0) === ((ipv4Value(base) & mask) >>> 0);
};
// RFC 1918 private ranges and the tailnet's CGNAT range only. Public,
// link-local (169.254/16), loopback and IPv6 addresses are never used.
export const isViewerReachableRelayAddress = (address: string): boolean =>
  net.isIPv4(address) && (inRange(address, '10.0.0.0', 8) || inRange(address, '172.16.0.0', 12) ||
    inRange(address, '192.168.0.0', 16) || inRange(address, '100.64.0.0', 10));

export function hostMediaRelayAddresses(guestIp: string): string[] {
  const addresses = new Set<string>();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal || !isViewerReachableRelayAddress(entry.address)) continue;
      // The VM's own NAT bridge is not reachable from viewers.
      if (inRange(entry.address, guestIp, 24)) continue;
      addresses.add(entry.address);
    }
  }
  return [...addresses].sort().slice(0, 8);
}

/** A well-formed STUN request header that may open a TURN-over-TCP connection. */
export function isAllowedFirstStunMessage(head: Buffer): boolean {
  if (head.length < 20) return false;
  const type = head.readUInt16BE(0), length = head.readUInt16BE(2);
  return (type & 0xc000) === 0 && ALLOWED_FIRST_TYPES.has(type) && head.readUInt32BE(4) === STUN_COOKIE &&
    length % 4 === 0 && length <= MAX_FIRST_MESSAGE - 20;
}

type Counters = Record<'accepted' | 'authenticated' | 'framingRejected' | 'authTimeouts' | 'limited' | 'blocked' | 'idleClosed', number>;

// The guest marker exists only while this watch runs (removed on exit), so a guest
// asks for the relay only when a Host is actually watching. The loop prints the
// guest's demand record once a second; payload is bounded.
const WATCH_COMMAND = [
  'umask 077', 'd="$HOME/.aglit-ai"', 'mkdir -p "$d"', 'm="$d/host-media-relay-host"',
  'f="$d/host-media-relay-demand.json"', 'r="$d/host-media-relay.json"', 'rm -f "$r"',
  `printf '{"version":1}' > "$m"`, `trap 'rm -f "$m" "$r"' EXIT HUP INT TERM`,
  'while :; do if [ -f "$f" ]; then head -c 256 "$f" | tr -d "\\n"; fi; echo; sleep 1; done',
].join('; ');

export function startCustomerGuestMediaRelay(input: {
  guestIp: string;
  ssh: readonly string[];
  destination: string;
  assertLive: () => Promise<void>;
  signal: AbortSignal;
  log?: (event: Record<string, unknown>) => void;
}): {close(): Promise<void>} {
  if (net.isIP(input.guestIp) !== 4) throw Error('Private guest IPv4 address required');
  const log = input.log ?? (event => console.info(JSON.stringify({kind: 'aglit-host-media-relay-v1', ...event})));
  const connections = new Set<() => void>();
  const perSource = new Map<string, number>();
  const attempts = new Map<string, number[]>();
  const failures = new Map<string, number[]>();
  const blockedUntil = new Map<string, number>();
  const listeners = new Map<string, {server: net.Server; port: number}>();
  const counters: Counters = {accepted: 0, authenticated: 0, framingRejected: 0, authTimeouts: 0, limited: 0, blocked: 0, idleClosed: 0};
  let loggedCounters = JSON.stringify(counters);
  let closed = false, demandSince: number | null = null, demandUntil = 0;
  let advertised = '', advertisedAt = 0, reconciling: Promise<void> | undefined, rerun = false;
  let watcher: ChildProcess | undefined, watchRetry: NodeJS.Timeout | undefined;

  const recent = (map: Map<string, number[]>, source: string, windowMs: number, add: boolean) => {
    const now = Date.now(), list = (map.get(source) ?? []).filter(at => now - at < windowMs);
    if (add) list.push(now);
    if (list.length) map.set(source, list); else map.delete(source);
    return list.length;
  };
  const fail = (source: string) => {
    if (recent(failures, source, FAIL_WINDOW_MS, true) >= FAILS_BEFORE_BLOCK) {
      blockedUntil.set(source, Date.now() + BLOCK_MS);
      failures.delete(source);
    }
  };

  const forward = (client: net.Socket) => {
    const source = client.remoteAddress ?? '';
    const blockEnd = blockedUntil.get(source);
    if (blockEnd && blockEnd > Date.now()) { counters.blocked++; client.destroy(); return; }
    if (blockEnd) blockedUntil.delete(source);
    const rate = recent(attempts, source, RATE_WINDOW_MS, true);
    if (closed || !source || connections.size >= MAX_GLOBAL || (perSource.get(source) ?? 0) >= MAX_PER_SOURCE || rate > RATE_PER_SOURCE) {
      counters.limited++; client.destroy(); return;
    }
    counters.accepted++;
    perSource.set(source, (perSource.get(source) ?? 0) + 1);
    let guest: net.Socket | undefined, head = Buffer.alloc(0), pending = Buffer.alloc(0), authenticated = false, ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(firstTimer); clearTimeout(authTimer);
      client.destroy(); guest?.destroy();
      connections.delete(end);
      const left = (perSource.get(source) ?? 1) - 1;
      if (left > 0) perSource.set(source, left); else perSource.delete(source);
    };
    connections.add(end);
    const firstTimer = setTimeout(() => { counters.framingRejected++; fail(source); end(); }, FIRST_MESSAGE_MS);
    // Authenticated means the guest's TURN server answered an Allocate with success,
    // which it does only after verifying the session's credentials.
    const authTimer = setTimeout(() => { if (!authenticated) { counters.authTimeouts++; fail(source); end(); } }, AUTH_DEADLINE_MS);
    for (const socket of [client]) {
      socket.setNoDelay(true);
      socket.setTimeout(IDLE_MS, () => { counters.idleClosed++; end(); });
      socket.on('error', end);
      socket.on('close', end);
    }
    const watchGuest = (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (!authenticated && pending.length >= 4) {
        const first = pending[0] >> 6;
        const length = pending.readUInt16BE(2);
        const total = first === 0 ? 20 + length : first === 1 ? 4 + length + ((4 - length % 4) % 4) : -1;
        if (total < 0) { counters.framingRejected++; end(); return; }
        if (pending.length < Math.max(total, first === 0 ? 20 : 4)) break;
        if (first === 0 && pending.readUInt16BE(0) === ALLOCATE_SUCCESS) {
          authenticated = true; counters.authenticated++; clearTimeout(authTimer);
        }
        pending = pending.subarray(total);
      }
      if (authenticated) { pending = Buffer.alloc(0); guest?.off('data', watchGuest); }
      else if (pending.length > MAX_PREAUTH_BYTES) end();
    };
    const onHead = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      if (head.length < 20) { if (head.length > 0 && head[0] >> 6 !== 0) { counters.framingRejected++; fail(source); end(); } return; }
      if (!isAllowedFirstStunMessage(head)) { counters.framingRejected++; fail(source); end(); return; }
      clearTimeout(firstTimer);
      client.off('data', onHead);
      client.pause();
      const connected = net.connect({host: input.guestIp, port: GUEST_TURN_PORT});
      guest = connected;
      connected.setNoDelay(true);
      connected.setTimeout(IDLE_MS, () => { counters.idleClosed++; end(); });
      connected.on('error', end);
      connected.on('close', end);
      connected.on('data', watchGuest);
      connected.once('connect', () => {
        if (ended) return;
        connected.write(head);
        head = Buffer.alloc(0);
        client.pipe(connected);
        connected.pipe(client);
      });
    };
    client.on('data', onHead);
  };

  const listen = (address: string) => new Promise<void>(resolve => {
    const server = net.createServer(forward);
    server.once('error', () => { server.close(); resolve(); });
    server.listen({port: 0, host: address, exclusive: true}, () => {
      const bound = server.address();
      if (closed || typeof bound !== 'object' || !bound || bound.address !== address) { server.close(); resolve(); return; }
      server.removeAllListeners('error');
      server.on('error', () => { /* Dropped on the next reconcile. */ });
      listeners.set(address, {server, port: bound.port});
      resolve();
    });
  });

  const guestCommand = (command: string) =>
    runCustomerGuestCommand('ssh', [...input.ssh, input.destination, command], input.assertLive, input.signal, 30_000);

  const closeListeners = () => {
    for (const {server} of listeners.values()) server.close();
    listeners.clear();
    for (const end of [...connections]) end();
  };

  const demandActive = () => demandSince !== null && demandUntil > Date.now();

  const reconcile = async (): Promise<void> => {
    if (reconciling) { rerun = true; return reconciling; }
    reconciling = (async () => {
      do {
        rerun = false;
        if (closed) return;
        if (!demandActive()) {
          if (listeners.size) {
            closeListeners();
            advertised = '';
            await guestCommand('rm -f "$HOME/.aglit-ai/host-media-relay.json"').catch(() => undefined);
          }
          continue;
        }
        const wanted = new Set(hostMediaRelayAddresses(input.guestIp));
        for (const [address, {server}] of listeners) {
          if (!wanted.has(address) || !server.listening) { listeners.delete(address); server.close(); }
        }
        for (const address of wanted) if (!listeners.has(address)) await listen(address);
        if (closed || !demandActive()) continue;
        const endpoints = [...listeners].map(([address, {port}]) => ({address, port}));
        const key = JSON.stringify({endpoints, demandSince});
        if (key === advertised && Date.now() - advertisedAt < RECONCILE_MS) continue;
        const record = Buffer.from(JSON.stringify({version: 1, demandSince, endpoints, expiresAt: Date.now() + RECORD_VALIDITY_MS})).toString('base64');
        await guestCommand(`umask 077; d="$HOME/.aglit-ai"; test -f "$d/host-media-relay-host" && printf %s '${record}' | /usr/bin/base64 -D > "$d/host-media-relay.json.tmp" && chmod 600 "$d/host-media-relay.json.tmp" && mv -f "$d/host-media-relay.json.tmp" "$d/host-media-relay.json"`)
          .then(() => { advertised = key; advertisedAt = Date.now(); })
          .catch(() => { /* Retried on the next demand line or reconcile. */ });
      } while (rerun && !closed);
    })().finally(() => { reconciling = undefined; });
    return reconciling;
  };

  const onDemandLine = (line: string) => {
    let since: number | null = null, until = 0;
    try {
      const value = line.trim() ? JSON.parse(line) as Record<string, unknown> : null;
      const now = Date.now();
      if (value?.version === 1 && typeof value.since === 'number' && typeof value.activeUntil === 'number' &&
        Number.isFinite(value.since) && value.activeUntil > now && value.activeUntil <= now + MAX_DEMAND_AHEAD_MS) {
        since = value.since; until = value.activeUntil;
      }
    } catch { /* Malformed demand is no demand. */ }
    const before = demandActive();
    const changed = since !== demandSince;
    demandSince = since; demandUntil = until;
    if (before !== demandActive() || changed) void reconcile();
  };

  const watch = async () => {
    watchRetry = undefined;
    if (closed) return;
    try { await input.assertLive(); } catch { if (!closed) watchRetry = setTimeout(() => void watch(), WATCH_RETRY_MS); return; }
    if (closed) return;
    const child = spawn('ssh', [...input.ssh, input.destination, WATCH_COMMAND], {stdio: ['ignore', 'pipe', 'ignore'], signal: input.signal});
    watcher = child;
    let buffered = '';
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (text: string) => {
      buffered += text;
      if (buffered.length > 4096) buffered = buffered.slice(-512);
      let index: number;
      while ((index = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, index);
        buffered = buffered.slice(index + 1);
        if (line.length <= 256) onDemandLine(line);
      }
    });
    child.on('error', () => { /* Handled by close. */ });
    child.on('close', () => {
      if (watcher === child) watcher = undefined;
      onDemandLine('');
      if (!closed) watchRetry = setTimeout(() => void watch(), WATCH_RETRY_MS);
    });
  };

  const tick = setInterval(() => {
    if (demandSince !== null && !demandActive()) onDemandLine('');
    else if (demandActive()) void reconcile();
    const now = Date.now();
    for (const [source, until] of blockedUntil) if (until <= now) blockedUntil.delete(source);
    const snapshot = JSON.stringify(counters);
    if (snapshot !== loggedCounters) { loggedCounters = snapshot; log({...counters, listeners: listeners.size, blockedSources: blockedUntil.size}); }
  }, 15_000);
  tick.unref?.();
  void watch();

  const onAbort = () => void close();
  input.signal.addEventListener('abort', onAbort, {once: true});
  const close = async () => {
    if (closed) return;
    closed = true;
    input.signal.removeEventListener('abort', onAbort);
    clearInterval(tick);
    if (watchRetry) clearTimeout(watchRetry);
    watcher?.kill();
    const servers = [...listeners.values()].map(({server}) => server);
    closeListeners();
    await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  };
  return Object.freeze({close});
}
