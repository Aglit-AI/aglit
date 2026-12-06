import net from 'node:net';
import os from 'node:os';
import {runCustomerGuestCommand} from './customer-mac-guest-provisioning';

/** Plain TCP forwarder from the physical host's LAN and tailnet addresses to
 * the NAT'd guest's own TURN listener (guest:3478). The guest keeps issuing
 * per-session TURN credentials and peer permissions; Host only moves bytes and
 * tells the guest where viewers can reach it. No Desktop logic lives here. */
const GUEST_TURN_PORT = 3478;
const MAX_CONNECTIONS = 64;
const REFRESH_MS = 60_000;
const REWRITE_MS = 5 * 60_000;
const VALIDITY_MS = 15 * 60_000;

const inRange = (address: string, base: string, bits: number): boolean => {
  const value = (ip: string) => ip.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((value(address) & mask) >>> 0) === ((value(base) & mask) >>> 0);
};
// Private LAN ranges and the tailnet's CGNAT range; never a public address.
const viewerReachable = (address: string): boolean =>
  inRange(address, '10.0.0.0', 8) || inRange(address, '172.16.0.0', 12) ||
  inRange(address, '192.168.0.0', 16) || inRange(address, 'TAILNET_IP', 10);

export function hostMediaRelayAddresses(guestIp: string): string[] {
  const addresses = new Set<string>();
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal || !viewerReachable(entry.address)) continue;
      // The VM's own NAT bridge is not reachable from viewers.
      if (inRange(entry.address, guestIp, 24)) continue;
      addresses.add(entry.address);
    }
  }
  return [...addresses].sort().slice(0, 8);
}

export function startCustomerGuestMediaRelay(input: {
  guestIp: string;
  ssh: readonly string[];
  destination: string;
  assertLive: () => Promise<void>;
  signal: AbortSignal;
}): {close(): Promise<void>} {
  if (net.isIP(input.guestIp) !== 4) throw Error('Private guest IPv4 address required');
  const sockets = new Set<net.Socket>();
  // One listener per advertised address: never a wildcard bind, so a public
  // interface on the host never exposes the guest's TURN listener.
  const listeners = new Map<string, {server: net.Server; port: number}>();
  let closed = false, written = '', writtenAt = 0, writing: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;

  const forward = (client: net.Socket) => {
    if (closed || sockets.size >= MAX_CONNECTIONS * 2) { client.destroy(); return; }
    const guest = net.connect({host: input.guestIp, port: GUEST_TURN_PORT});
    for (const socket of [client, guest]) {
      sockets.add(socket);
      socket.setNoDelay(true);
      socket.on('error', () => { client.destroy(); guest.destroy(); });
      socket.on('close', () => { sockets.delete(socket); client.destroy(); guest.destroy(); });
    }
    client.pipe(guest);
    guest.pipe(client);
  };

  const listen = (address: string) => new Promise<void>(resolve => {
    const server = net.createServer(forward);
    server.once('error', () => { server.close(); resolve(); });
    server.listen({port: 0, host: address, exclusive: true}, () => {
      const bound = server.address();
      if (closed || typeof bound !== 'object' || !bound) { server.close(); resolve(); return; }
      server.removeAllListeners('error');
      server.on('error', () => { /* Dropped on the next reconcile. */ });
      listeners.set(address, {server, port: bound.port});
      resolve();
    });
  });

  const advertise = async () => {
    const endpoints = [...listeners].map(([address, {port}]) => ({address, port}));
    const key = JSON.stringify(endpoints);
    if (key === written && Date.now() - writtenAt < REWRITE_MS) return;
    const record = Buffer.from(JSON.stringify({version: 1, endpoints, expiresAt: Date.now() + VALIDITY_MS})).toString('base64');
    const command = `umask 077; mkdir -p "$HOME/.aglit-ai" && printf %s '${record}' | /usr/bin/base64 -D > "$HOME/.aglit-ai/host-media-relay.json.tmp" && mv -f "$HOME/.aglit-ai/host-media-relay.json.tmp" "$HOME/.aglit-ai/host-media-relay.json"`;
    await runCustomerGuestCommand('ssh', [...input.ssh, input.destination, command], input.assertLive, input.signal, 30_000)
      .then(() => { written = key; writtenAt = Date.now(); })
      .catch(() => { /* Retried on the next refresh. */ });
  };

  // Re-bind when the host's LAN or tailnet addresses change, then re-advertise.
  const reconcile = async () => {
    if (closed || writing) return;
    writing = (async () => {
      const wanted = new Set(hostMediaRelayAddresses(input.guestIp));
      for (const [address, {server}] of listeners) {
        if (!wanted.has(address) || !server.listening) { listeners.delete(address); server.close(); }
      }
      for (const address of wanted) if (!listeners.has(address)) await listen(address);
      if (!closed) await advertise();
    })().finally(() => { writing = undefined; });
    await writing;
  };

  void reconcile();
  timer = setInterval(() => void reconcile(), REFRESH_MS);
  timer.unref?.();
  const onAbort = () => void close();
  input.signal.addEventListener('abort', onAbort, {once: true});

  const close = async () => {
    if (closed) return;
    closed = true;
    input.signal.removeEventListener('abort', onAbort);
    if (timer) clearInterval(timer);
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    const servers = [...listeners.values()].map(({server}) => server);
    listeners.clear();
    await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  };
  return Object.freeze({close});
}
