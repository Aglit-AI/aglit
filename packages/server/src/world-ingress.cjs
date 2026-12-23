'use strict';
const https = require('node:https');
const host = 'world.staging.aglit.ai';

// Reserve World even before its certificate arrives. Never fall back to the API.
function classify(req) {
  const names = [req.headers.host, req.headers[':authority']].filter(x => x !== undefined);
  const sni = req.socket.servername;
  const world = value => typeof value === 'string' && value.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '') === host;
  if (!world(sni) && !names.some(world)) return 'other';
  if (sni !== host || !names.length || !names.every(x => x === host || x === host + ':443')) return 'deny';
  if (/[^\x21-\x7e]/.test(req.url) || !/^\/(?![\/\\])/.test(req.url) || req.headers['transfer-encoding'] ||
      Number(req.headers['content-length'] || 0) !== 0) return 'deny';
  return 'world';
}

function forward(req, dest, target, head) {
  const kind = classify(req);
  if (kind === 'other') return false;
  const ws = head !== undefined;
  if (ws) dest.on('error', () => dest.destroy());
  function reject(code) {
    if (dest.destroyed) return;
    if (ws) dest.end('HTTP/1.1 ' + code + ' Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    else if (dest.headersSent) dest.destroy();
    else dest.writeHead(code, {'cache-control':'no-store'}).end();
  }
  if (kind !== 'world' || !target) { reject(421); return true; }
  // Preview has no sessions. Do not expose parent-domain cookies, bearer
  // tokens or any caller-supplied forwarding headers to this guest.
  const headers = {host};
  if (req.headers.origin && req.headers.origin !== 'https://' + host) { reject(403); return true; }
  if (ws) {
    if (req.method !== 'GET' || req.url !== '/ws' || req.headers.origin !== 'https://' + host ||
        req.headers.upgrade?.toLowerCase() !== 'websocket' ||
        req.headers['sec-websocket-version'] !== '13' || !req.headers['sec-websocket-key']) {
      reject(403); return true;
    }
    Object.assign(headers, {connection:'Upgrade', upgrade:'websocket', origin:req.headers.origin,
      'sec-websocket-version':'13', 'sec-websocket-key':req.headers['sec-websocket-key']});
  } else if (!['GET','HEAD'].includes(req.method)) { reject(405); return true; }
  const upstream = https.request({hostname:target, servername:target, port:8443, method:req.method,
    path:req.url, headers, agent:false});
  const timer = setTimeout(() => upstream.destroy(), 15000);
  const stop = () => clearTimeout(timer);
  dest.once('close', () => { stop(); upstream.destroy(); });
  upstream.on('error', () => { stop(); reject(502); });
  upstream.on('response', res => {
    stop();
    if (ws || dest.destroyed) { res.destroy(); reject(502); return; }
    const out = {};
    for (const key of ['content-type','content-length','content-security-policy','cache-control',
      'etag','referrer-policy','x-content-type-options']) {
      if (res.headers[key] !== undefined) out[key] = res.headers[key];
    }
    res.on('error', () => dest.destroy());
    dest.writeHead(res.statusCode, out);
    res.pipe(dest);
  });
  if (ws) upstream.on('upgrade', (res, peer, first) => {
    stop();
    if (dest.destroyed || res.statusCode !== 101 || !res.headers['sec-websocket-accept']) {
      peer.destroy(); reject(502); return;
    }
    dest.on('error', () => peer.destroy());
    peer.on('error', () => dest.destroy());
    dest.once('close', () => peer.destroy());
    peer.once('close', () => dest.end());
    dest.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' +
      res.headers['sec-websocket-accept'] + '\r\n\r\n');
    if (first.length) dest.write(first);
    if (head.length) peer.write(head);
    peer.pipe(dest).pipe(peer);
  });
  upstream.end();
  return true;
}
module.exports = {host, classify, forward};
