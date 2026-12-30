import { addAbortSignal } from 'node:stream';
import { connect, checkServerIdentity, type PeerCertificate } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { privateInterfaces, reachablePeer, type PeerAddress, type PeerRoute } from './peer-stream-network';

export function peerTls(certificate: string) {
  const pinned = new X509Certificate(certificate);
  return {
    // Trust only this leaf from the encrypted open response. It is not a CA.
    // Still enforce exact DER, validity, key purpose and IP subject alternative name.
    minVersion: 'TLSv1.3' as const, ca: certificate, allowPartialTrustChain: true, rejectUnauthorized: true,
    checkServerIdentity: (host: string, cert: PeerCertificate) =>
      pinned.raw.equals(cert.raw) ? checkServerIdentity(host, cert) : Error('Peer certificate changed'),
  };
}

// Probe TLS only. Never race signed upgrades or replay a file write or SSH command.
function reachable(endpoint: PeerAddress, certificate: string, signal: AbortSignal) {
  return new Promise<PeerAddress>((resolve, reject) => {
    signal.throwIfAborted();
    const socket = addAbortSignal(signal, connect({host:endpoint.address, port:endpoint.port, ...peerTls(certificate)}));
    socket.once('secureConnect', () => { socket.destroy(); resolve(endpoint); });
    socket.on('error', reject);
    socket.once('close', () => reject(Error('Peer closed')));
  });
}

export async function selectPeerStream(route?: PeerRoute) {
  if (!route) return;
  const {certificate, endpoints} = route;
  if (typeof certificate !== 'string' || certificate.length > 4096 || !Array.isArray(endpoints) ||
      !endpoints.length || endpoints.length > 4) throw Error('Invalid private stream offer');
  const local = privateInterfaces();
  const available = endpoints.filter(e => typeof e?.address === 'string' &&
    Number.isInteger(e.port) && e.port >= 1024 && e.port <= 65535 &&
    local.some(i => reachablePeer(i, e.address)));
  const pending = new AbortController();
  const timeout = setTimeout(() => pending.abort(), 1800);
  try {
    // Prefer the LAN. An existing overlay can connect even across different LANs.
    const {address,port} = await Promise.any(available.map(async endpoint => {
      if (endpoint.address.startsWith('100.') && available.some(e => !e.address.startsWith('100.')))
        await new Promise(resolve => setTimeout(resolve, 120));
      return reachable(endpoint,certificate,pending.signal);
    }));
    return {origin:'https://' + address + ':' + port, certificate};
  } catch (error) {
    const failures = error instanceof AggregateError ? error.errors : [];
    const reasons = failures.map(e => /^[A-Z_0-9]{1,64}$/.test(e?.code) ? e.code : 'CLOSED');
    console.warn('[SshTunnel] Private TLS reachability', { candidates: available.length, reasons });
    return undefined;
  }
  finally { clearTimeout(timeout); pending.abort(); }
}
