import { generateKeyPair, randomBytes } from 'node:crypto';
import { Socket } from 'node:net';
import { createServer } from 'node:https';
import { promisify } from 'node:util';
import { privateInterfaces, reachablePeer, type PeerAddress } from './peer-stream-network';
import { handlePrivateSshUpgrade, SSH_STREAM_PATH } from './ssh-tunnel-websocket';

// The authenticated, nonce-bound open response is the trust channel for this
// short-lived TLS certificate. No private keys on disk or trust-store changes.
async function issue(addresses: string[]) {
  const {privateKey, publicKey} = await promisify(generateKeyPair)('rsa', {
    modulusLength: 2048, privateKeyEncoding: {format:'pem', type:'pkcs8'},
    publicKeyEncoding: {format:'pem', type:'spki'},
  });
  const forge = require('node-forge');
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey);
  cert.serialNumber = '01' + randomBytes(16).toString('hex');
  cert.validity.notBefore = new Date(Date.now() - 300_000);
  cert.validity.notAfter = new Date(Date.now() + 1_200_000);
  cert.setSubject([{name:'commonName', value:'Aglit device stream'}]);
  cert.setIssuer(cert.subject.attributes);
  cert.setExtensions([
    {name:'basicConstraints', cA:false},
    {name:'extKeyUsage', serverAuth:true},
    {name:'subjectAltName', altNames:addresses.map(ip => ({type:7, ip}))},
  ]);
  cert.sign(forge.pki.privateKeyFromPem(privateKey), forge.md.sha256.create());
  return {key:privateKey, cert:forge.pki.certificateToPem(cert) as string};
}

let current: {network:string; expires:number; keys:ReturnType<typeof issue>} | undefined;

export async function offerPeerStream(tunnelId: string) {
  const interfaces = privateInterfaces();
  if (!interfaces.length) return;
  const addresses = interfaces.map(i => i.address);
  const network = addresses.join(',');
  if (current?.network !== network || current.expires < Date.now()) {
    const keys = issue(addresses);
    current = {network, expires:Date.now() + 600_000, keys};
    void keys.catch(() => { if (current?.keys === keys) current = undefined; });
  }
  const keys = await current.keys;
  const listeners = interfaces.map(local => {
    const server = createServer({...keys, minVersion:'TLSv1.3', handshakeTimeout:3000,
      headersTimeout:4000, requestTimeout:5000, maxHeaderSize:8192}, (_req,res) => {
      res.writeHead(404, {'Connection':'close'}).end();
    });
    server.maxConnections = 6;
    server.setTimeout(5000, socket => socket.destroy());
    server.on('connection', socket => {
      if (!(socket instanceof Socket) || !reachablePeer(local, socket.remoteAddress ?? '')) socket.destroy();
    });
    server.on('upgrade', (request, socket, head) => {
      let url: URL;
      try { url = new URL(request.url ?? '', 'https://localhost'); }
      catch { socket.destroy(); return; }
      if (url.pathname !== SSH_STREAM_PATH || url.searchParams.get('tunnel_id') !== tunnelId ||
          request.headers.authorization || request.headers.cookie) {
        socket.destroy(); return;
      }
      if (!(socket instanceof Socket)) { socket.destroy(); return; }
      socket.setTimeout(0);
      void handlePrivateSshUpgrade(request, socket, head).catch(() => socket.destroy());
    });
    const ready = new Promise<PeerAddress | undefined>(resolve => {
      server.on('error', () => { server.close(); resolve(undefined); });
      server.listen({host:local.address, port:0, exclusive:true, backlog:6}, () => {
        const bound = server.address();
        resolve(bound && typeof bound !== 'string' ? {address:local.address, port:bound.port} : undefined);
      });
    });
    return {server, ready};
  });
  const endpoints = (await Promise.all(listeners.map(l => l.ready))).filter((v):v is PeerAddress => !!v);
  if (!endpoints.length) return;
  // Stop accepting on every interface on claim, cancellation, revocation or expiry.
  // Closing the listener does not close the upgraded authenticated socket.
  const close = () => { for (const {server} of listeners) if (server.listening) server.close(); };
  return {route:{certificate:keys.cert, endpoints}, close};
}
