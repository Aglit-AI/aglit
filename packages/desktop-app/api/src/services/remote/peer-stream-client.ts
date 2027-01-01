import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { preferredLanEndpoint, startWireGuard, type PeerRoute } from './peer-stream-network';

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

export async function selectPeerStream(route: PeerRoute | undefined, secret:string, fallback?: (ticket: string) => Promise<number>) {
  if (!route || typeof route.certificate!=='string' || route.certificate.length>4096 ||
      !Array.isArray(route.endpoints) || !route.endpoints.length || route.endpoints.length>4 ||
      !/^[a-f0-9]{64}$/.test(route.publicKey)) throw Error('Both devices need the WireGuard update.');
  peerTls(route.certificate);
  const lan = preferredLanEndpoint(route.endpoints);
  const offer = lan ? { ...route, endpoints: [lan, ...route.endpoints.filter(peer => peer !== lan)] } : route;
  const started = performance.now();
  let relayed = false;
  const helper = await startWireGuard({secret, offer}).catch(async error => {
    if (!fallback || !route.relayTicket) throw error;
    // A single lost handshake can otherwise put a long-lived mount on
    // relay. Retry just the likely LAN path within the original dial budget.
    const remaining = 13000 - (performance.now() - started);
    if (lan && remaining >= 3000 && error?.retryable === true) {
      const retry = await startWireGuard({secret, offer: {...route, endpoints: [lan]}}, 3000)
        .catch(() => undefined);
      if (retry) return retry;
    }
    relayed = true;
    return {port: await fallback(route.relayTicket)};
  });
  return {relayed,origin:'https://127.0.0.1:'+helper.port,certificate:route.certificate};
}
