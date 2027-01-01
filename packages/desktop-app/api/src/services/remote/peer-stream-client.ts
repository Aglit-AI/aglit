import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { X509Certificate } from 'node:crypto';
import { startWireGuard, type PeerRoute } from './peer-stream-network';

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
  let relayed = false;
  const helper = await startWireGuard({secret,offer:route}).catch(async error => {
    if (!fallback || !route.relayTicket) throw error;
    relayed = true;
    return {port: await fallback(route.relayTicket)};
  });
  return {relayed,origin:'https://127.0.0.1:'+helper.port,certificate:route.certificate};
}
