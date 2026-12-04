'use strict';

// Standalone Desktop on an enrolled VM recognizes the local Aglit iOS bridge.
// Forward only that bridge's simulator protocol to the VM's original host.
const http = require('node:http');
const { timingSafeEqual } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pipeline } = require('node:stream');

const upstream = process.env.AGLIT_IOS_SIMULATOR_RELAY_HOST;
const secret = process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN;
const udid = process.env.AGLIT_IOS_SIMULATOR_RELAY_UDID;
const port = 51873;
if (process.platform !== 'darwin' || !/^[a-f0-9]{64}$/.test(secret ?? '') ||
    !/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/.test(udid ?? '') ||
    !/^VirtualMac[0-9,]+$/.test(execFileSync('/usr/sbin/sysctl', ['-n', 'hw.model'], { encoding: 'utf8' }).trim())) {
  throw Error('The simulator relay requires the original enrolled Mac VM and its private bridge token');
}
const route = execFileSync('/sbin/route', ['-n', 'get', 'default'], { encoding: 'utf8', timeout: 5000 });
const gateway = /^\s*gateway:\s+(\d+\.\d+\.\d+\.\d+)\s*$/m.exec(route)?.[1];
if (upstream !== gateway || !/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(upstream ?? '')) {
  throw Error('The simulator relay must connect to its original private VM gateway');
}

const bearer = Buffer.from('Bearer ' + secret);
const getRoutes = new Set(['/health', '/simulators', '/devices', '/devices?includeControl=1']);
const postRoutes = new Set(['/simulator/action', '/simulator/screenshot']);

function finish(res, status) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: false }));
}

const server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
  const supplied = Buffer.from(req.headers.authorization ?? '');
  if (supplied.length !== bearer.length || !timingSafeEqual(bearer, supplied)) {
    finish(res, 401);
    return;
  }

  const post = req.method === 'POST' && postRoutes.has(req.url);
  if (!post && (req.method !== 'GET' || !getRoutes.has(req.url))) {
    finish(res, 404);
    return;
  }
  const length = req.headers['content-length'];
  if (req.headers['transfer-encoding'] || (post
    ? !/^[0-9]{1,5}$/.test(length ?? '') || Number(length) < 1 || Number(length) > 65536 ||
      req.headers['content-type'] !== 'application/json'
    : length !== undefined && length !== '0')) {
    finish(res, 400);
    return;
  }

  if (req.url === '/devices' || req.url === '/devices?includeControl=1') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true,"devices":[]}');
    return;
  }

  let body;
  if (post) {
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 65536) throw Error('Simulator request too large');
        chunks.push(chunk);
      }
      body = Buffer.concat(chunks);
      if (body.length !== Number(length) || JSON.parse(body.toString()).udid !== udid) {
        finish(res, 403);
        return;
      }
    } catch {
      finish(res, 400);
      return;
    }
  }

  const upstreamRequest = http.request({
    host: upstream,
    port,
    method: req.method,
    path: req.url,
    signal: AbortSignal.timeout(20000),
    headers: {
      authorization: bearer.toString(),
      ...(post ? { 'content-type': 'application/json', 'content-length': length } : {}),
    },
  }, async upstreamResponse => {
    if (req.url === '/simulators' && upstreamResponse.statusCode === 200) {
      try {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of upstreamResponse) {
          bytes += chunk.length;
          if (bytes > 65536) throw Error('Simulator inventory too large');
          chunks.push(chunk);
        }
        const inventory = JSON.parse(Buffer.concat(chunks).toString());
        if (inventory.ok !== true || !Array.isArray(inventory.devices)) throw Error('Invalid simulator inventory');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, devices: inventory.devices.filter(device => device?.udid === udid) }));
      } catch {
        finish(res, 502);
      }
      return;
    }
    res.writeHead(upstreamResponse.statusCode, { 'content-type': 'application/json' });
    pipeline(upstreamResponse, res, () => {});
  });
  upstreamRequest.on('error', () => finish(res, 502));
  res.on('close', () => upstreamRequest.destroy());
  upstreamRequest.end(body);
});

server.listen(port, '127.0.0.1');

