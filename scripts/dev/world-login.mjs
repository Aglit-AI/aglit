// Run on the host, never in the game VM. Node 22, no dependencies.
import http from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const random = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const guard = {
  'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff', 'content-security-policy': "frame-ancestors 'none'",
};
const upstream = { hostname: '127.0.0.1', port: 58182, agent: false };
const log = reason => console.warn(JSON.stringify({ id: randomUUID(), target: 'world', reason }));

// Serialized into the signed-out page. The opener never receives a credential.
function frameLogin() {
  if (self === top) return;
  const form = document.querySelector('form');
  const fallback = document.querySelector('a');
  form.onsubmit = async event => {
    event.preventDefault();
    fallback.hidden = false;
    const name = 'world' + crypto.randomUUID();
    const popup = window.open('about:blank', name, 'popup,width=520,height=720');
    if (!popup) return;
    try {
      const attempt = await fetch('/auth/prepare', { method: 'POST' });
      if (!attempt.ok) throw Error();
      const input = document.createElement('input');
      input.name = 'ticket';
      input.type = 'hidden';
      input.value = await attempt.text();
      const post = document.createElement('form');
      post.method = 'post';
      post.action = '/auth/popup';
      post.target = name;
      post.append(input);
      document.body.append(post);
      let busy = false;
      const finish = async () => {
        if (busy) return;
        busy = true;
        try {
          const result = await fetch('/auth/finish', { method: 'POST' });
          if (result.status === 204) location.reload();
          if (result.status !== 202) stop();
        } catch { stop(); }
        busy = false;
      };
      const listener = e => {
        if (e.origin === location.origin && e.source === popup && e.data === 'world-finished') finish();
      };
      const timer = setInterval(finish, 2500);
      function stop() {
        clearInterval(timer);
        removeEventListener('message', listener);
      }
      addEventListener('message', listener);
      setTimeout(stop, 600000);
      post.submit();
      post.remove();
    } catch { popup.close(); }
  };
}

export function worldProxy(dev = false) {
  const domain = process.env.AGLIT_TAILSCALE_DOMAIN;
  if (!dev && !/^tail[a-z0-9]+\.ts\.net$/.test(domain || '')) throw Error('Missing Staging tailnet domain');
  const origin = dev ? 'http://localhost:8781' : 'https://brian.' + domain + ':8443';
  const ancestors = dev ? 'https://dev.aglit.ai http://127.0.0.1:8782' : 'https://staging.aglit.ai';
  const frames = new Map();
  const login = dev ? 'https://dev.aglit.ai' : 'https://staging.aglit.ai';
  const host = new URL(origin).host;
  const cookie = dev ? 'world_dev' : '__Host-world';
  const sessions = new Map();
  const drop = key => {
    const current = sessions.get(key);
    sessions.delete(key);
    if (current?.ticket) frames.delete(current.ticket);
    if (current) {
      clearTimeout(current.timeout);
      for (const socket of current.sockets) socket.destroy();
    }
  };
  const save = (res, data, seconds) => {
    const id = random();
    const key = hash(id);
    sessions.set(key, { ...data, sockets: new Set(), expires: Date.now() + seconds * 1000,
      timeout: setTimeout(() => drop(key), seconds * 1000).unref() });
    setCookie(res, id, seconds, data.frameKey ? cookie + '_popup' : cookie);
    return key;
  };
  const setCookie = (res, value, age, name = cookie) => res.setHeader('Set-Cookie',
    name + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=' + age);
  const keyFor = (req, name = cookie) => {
    const pairs = (req.headers.cookie || '').split(';').map(x => x.trim()).filter(x => x.startsWith(name + '='));
    return pairs.length === 1 ? hash(pairs[0].slice(name.length + 1)) : '';
  };
  const lookup = key => {
    const session = sessions.get(key);
    if (session && session.expires <= Date.now()) drop(key);
    return sessions.get(key);
  };
  const playerHeaders = session => ({
    Host: host, 'X-World-Player-Id': session.playerId, 'X-World-Display-Name': session.displayName,
  });
  const server = http.createServer(async (req, res) => {
    for (const [key, value] of Object.entries(guard)) res.setHeader(key, value);
    const reject = (reason, status = 400) => {
      log(reason);
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<p>Could not sign in. <a href="/">Return to World</a></p>');
    };
    const redirect = location => res.writeHead(303, { location }).end();
    if (req.headers.host !== host || !/^\/(?!\/)/.test(req.url) || /[\\#\s]/.test(req.url))
      return reject('host_or_path');
    const url = new URL(req.url, origin);
    const path = url.pathname;
    if (url.origin !== origin || path !== req.url.split('?')[0] || /%(?:25|2f|5c|2e)/i.test(path))
      return reject('path');
    const key = keyFor(req);
    const current = lookup(key);
    const provider = url.searchParams.get('provider');
    const alias = req.method === 'GET' && path === '/auth/login' &&
      (provider === 'google' || provider === 'apple') && [...url.searchParams].length === 1;
    if (alias || req.method === 'POST') {
      if (!alias && (req.headers.origin !== origin || url.search)) return reject('origin', 403);
      if (path === '/auth/logout') {
        drop(key);
        setCookie(res, '', 0);
        return redirect('/');
      }
      if (path === '/auth/finish') {
        if (!current?.ticket) return reject('frame_cookie', 403);
        if (!current.result) return res.writeHead(202).end();
        drop(key);
        if (current.result.identity && current.result.until > Date.now())
          save(res, current.result.identity, Math.floor((current.result.until - Date.now()) / 1000));
        else setCookie(res, '', 0);
        return res.writeHead(204).end();
      }
      if (!alias && !['/auth/start', '/auth/prepare', '/auth/popup'].includes(path)) return reject('post_path', 404);
      if (sessions.size >= 512) return reject('limit', 429);
      if (path === '/auth/prepare') {
        drop(key);
        const ticket = random();
        frames.set(ticket, save(res, { ticket }, 600));
        return res.writeHead(200, { 'content-type': 'text/plain' }).end(ticket);
      }
      let frameKey;
      if (path === '/auth/popup') {
        if (req.headers['content-length'] !== '50') return reject('popup_input');
        let body = '';
        try { for await (const chunk of req) body += chunk; } catch { return reject('popup_closed'); }
        const ticket = /^ticket=([\w-]{43})$/.exec(body)?.[1];
        frameKey = frames.get(ticket);
        if (!frameKey || !lookup(frameKey)) return reject('popup_ticket');
        frames.delete(ticket);
      }
      drop(frameKey ? keyFor(req, cookie + '_popup') : key);
      const state = random(), verifier = random();
      save(res, { state, verifier, frameKey }, 600);
      const start = new URL('/auth/game/start', login);
      start.search = new URLSearchParams({ target: 'world', state, challenge: hash(verifier) });
      if (alias) {
        const providerStart = new URL('/auth/providers/' + provider + '/start', login);
        providerStart.searchParams.set('return_to', '/auth/game/resume' + start.search);
        return redirect(providerStart.href);
      }
      return redirect(start.href);
    }
    if (req.method !== 'GET') return reject('method', 405);
    if (path === '/auth/callback') {
      const q = url.searchParams;
      const popup = keyFor(req, cookie + '_popup');
      const isPopup = !!q.get('state') && lookup(popup)?.state === q.get('state');
      const attempt = isPopup ? lookup(popup) : current;
      if (!attempt?.state || q.getAll('state').length !== 1 || q.get('state') !== attempt.state)
        return reject('state');
      drop(isPopup ? popup : key);
      setCookie(res, '', 0, isPopup ? cookie + '_popup' : cookie);
      const finish = identity => {
        if (attempt.frameKey) {
          const frame = lookup(attempt.frameKey);
          if (frame) frame.result = { identity, until: Date.now() + 300000 };
          return redirect('/auth/done');
        }
        if (identity) save(res, identity, 300);
        return redirect('/');
      };
      if (q.get('error') === 'access_denied' && [...q].length === 2) {
        log('cancelled');
        return finish(null);
      }
      const code = q.get('code');
      if ([...q].length !== 2 || !code || !/^[\w-]{43}$/.test(code)) return reject('callback');
      try {
        const response = await fetch(login + '/auth/game/exchange', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: 'world', code, verifier: attempt.verifier }),
        });
        if (response.status !== 200) return reject('exchange_' + response.status, response.status === 429 ? 429 : 503);
        const identity = await response.json();
        if (Object.keys(identity).length !== 2 || typeof identity.playerId !== 'string' ||
            !/^p_[a-f0-9]{64}$/.test(identity.playerId) || typeof identity.displayName !== 'string' ||
            !/^Player [0-9A-F]{6}$/.test(identity.displayName)) return reject('identity', 503);
        return finish(identity);
      } catch { return reject('unavailable', 503); }
    }
    if (path === '/auth/done') {
      const nonce = random();
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; frame-ancestors 'none'; script-src 'nonce-" + nonce + "'" });
      return res.end('<p>Return to Aglit World.</p><script nonce="' + nonce +
        '">window.opener?.postMessage("world-finished",location.origin);window.close()</script>');
    }
    if (path === '/auth/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(current?.playerId
        ? { available: true, signedIn: true, name: current.displayName }
        : { available: true, signedIn: false }));
    }
    if (path === '/health' || /^\/auth(?:\/|$)/i.test(path) || path.includes('%')) return reject('path', 404);
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('content-security-policy', 'frame-ancestors ' + ancestors);
    if (!current?.playerId) {
      const nonce = random();
      if (path !== '/') return reject('signed_out', 401);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; connect-src 'self'; script-src 'nonce-" + nonce + "'; base-uri 'none'; frame-ancestors " + ancestors });
      return res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aglit World</title>' +
        '<style>body{margin:0;background:radial-gradient(ellipse at bottom,#155956,#081826 80%);display:grid;min-height:100svh;place-items:center;text-align:center;color:#f7f4e6;font:17px system-ui}h1{font:clamp(44px,8vw,86px) Georgia;margin:0}button{margin:24px;border:0;border-radius:32px;background:#fee5a2;color:#132637;padding:15px 34px;font:bold 18px system-ui;cursor:pointer}</style>' +
        '<main><h1>Aglit World</h1><p>Play with your Aglit account.</p><form action="/auth/start" method="post"><button>Sign in</button></form><a hidden style="color:white" href="/" target="_blank" rel="noopener">Open World in a new tab</a></main>' +
        '<script nonce="' + nonce + '">' + frameLogin.toString() + ';frameLogin()</script>');
    }
    const get = http.get({ ...upstream, path: url.pathname + url.search, headers: playerHeaders(current) }, reply => {
      const headers = {};
      for (const name of ['content-type', 'content-length', 'content-encoding'])
        if (reply.headers[name]) headers[name] = reply.headers[name];
      res.writeHead(reply.statusCode, headers);
      reply.on('error', () => res.destroy()).pipe(res);
    });
    get.setTimeout(10000, () => get.destroy(new Error('timeout')));
    get.on('error', () => res.headersSent ? res.destroy() : reject('upstream', 502));
    res.on('close', () => get.destroy());
  });

  server.on('upgrade', (req, socket, head) => {
    const current = lookup(keyFor(req));
    const h = req.headers;
    const refuse = reason => {
      log(reason);
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    };
    if (req.method !== 'GET' || req.url !== '/ws' || h.host !== host || h.origin !== origin ||
        h.upgrade?.toLowerCase() !== 'websocket' || h['sec-websocket-version'] !== '13' ||
        !/^[A-Za-z0-9+/]{22}==$/.test(h['sec-websocket-key'] || '')) return refuse('upgrade');
    if (!current?.playerId) return refuse('socket_signed_out');
    current.sockets.add(socket);
    const get = http.get({ ...upstream, path: '/ws', headers: {
      ...playerHeaders(current), Connection: 'Upgrade', Upgrade: 'websocket', Origin: origin,
      'Sec-WebSocket-Key': h['sec-websocket-key'], 'Sec-WebSocket-Version': '13',
    } });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => { current.sockets.delete(socket); get.destroy(); });
    get.on('error', () => socket.destroy());
    get.setTimeout(5000, () => get.destroy(new Error('timeout')));
    get.on('response', response => { response.destroy(); refuse('upgrade_refused'); });
    get.on('upgrade', (response, peer, first) => {
      const accept = createHash('sha1').update(h['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      if (socket.destroyed || response.statusCode !== 101 || response.headers['sec-websocket-accept'] !== accept) {
        peer.destroy();
        return refuse('handshake');
      }
      peer.setTimeout(0);
      peer.on('error', () => peer.destroy());
      peer.on('close', () => socket.destroy());
      socket.on('close', () => peer.destroy());
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
      if (head.length) peer.write(head);
      if (first.length) socket.write(first);
      socket.pipe(peer).pipe(socket);
    });
  });
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const dev = process.argv[2] === '--dev';
  worldProxy(dev).listen(dev ? 8781 : 58183, '127.0.0.1', () => console.log('World login ready'));
}
