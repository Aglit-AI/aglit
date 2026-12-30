import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';

export type PeerAddress = { address: string; port: number };
export type PeerRoute = { certificate: string; endpoints: PeerAddress[] };

// No Internet destinations, DNS, port forwarding or wildcard listeners.
// Limit LAN discovery to a connected subnet. A tailnet is a routed overlay.
function range(address: string) {
  if (!isIPv4(address)) return;
  const [a,b] = address.split('.').map(Number);
  if (a === 100 && b >= 64 && b <= 127) return 'overlay';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'lan';
}

export function privateInterfaces() {
  return Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? []).filter(item => {
      const kind = range(item.address);
      return !item.internal && (kind === 'lan' ||
        (kind === 'overlay' && /^(utun\d+|tailscale.*)$/i.test(name)));
    })
  ).sort((a,b) => Number(range(a.address) === 'overlay') - Number(range(b.address) === 'overlay')).slice(0, 4);
}

export function reachablePeer(local: {address: string; netmask: string}, peer: string) {
  const kind = range(peer);
  if (!kind || kind !== range(local.address) || local.address === peer) return false;
  if (kind === 'overlay') return true;
  const mask = local.netmask.split('.').map(Number);
  const host = local.address.split('.').map(Number);
  return mask[0] === 255 && peer.split('.').every((part,i) => ((Number(part) ^ host[i]) & mask[i]) === 0);
}
