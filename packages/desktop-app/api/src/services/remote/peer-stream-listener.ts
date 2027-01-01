import { generateKeyPair, randomBytes } from 'node:crypto';
import { offerRelay } from './peer-stream-relay';
import { Socket } from 'node:net';
import { createServer } from 'node:https';
import { promisify } from 'node:util';
import { directAddresses, startWireGuard } from './peer-stream-network';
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

let current: { expires:number; keys:ReturnType<typeof issue> } | undefined;

export async function offerPeerStream(tunnelId: string, peerKey: string) {
  const addresses = directAddresses();
  if (!addresses.length) return;
  if (!current || current.expires < Date.now()) {
    const keys = issue(['127.0.0.1']);
    current = {expires:Date.now()+600_000,keys};
    void keys.catch(() => { if (current?.keys === keys) current = undefined; });
  }
  const keys = await current.keys;
    const server = createServer({...keys, minVersion:'TLSv1.3', handshakeTimeout:3000,
      headersTimeout:4000, requestTimeout:5000, maxHeaderSize:8192}, (_req,res) => {
      res.writeHead(404, {'Connection':'close'}).end();
    });
    server.maxConnections = 6;
    server.setTimeout(5000, socket => socket.destroy());
    server.on('connection', socket => {
      if (!(socket instanceof Socket) || socket.remoteAddress !== '127.0.0.1') socket.destroy();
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
    try {
      await new Promise<void>((resolve,reject) => {
        server.on('error',reject);
        server.listen({host:'127.0.0.1',port:0,exclusive:true,backlog:1},resolve);
      });
      const bound = server.address();
      if (!bound || typeof bound === 'string') throw Error('No local listener');
      const helper = await startWireGuard({peerKey,localPort:bound.port});
      const relay = offerRelay(bound.port);
      const endpoints = addresses.map(address => ({address,port:helper.port}));
      return {
        route:{relayTicket:relay?.ticket,certificate:keys.cert,endpoints,publicKey:helper.publicKey},
        close:() => { relay?.release(); if (server.listening) server.close(); helper.close(); },
        claim:() => { relay?.release(); if (server.listening) server.close(); },
      };
    } catch (error) {
      if (server.listening) server.close();
      throw error;
    }
}
