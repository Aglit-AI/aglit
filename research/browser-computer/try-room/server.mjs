import { upgradeReader } from './wisp.mjs';
// Private Dev only. Serve the real Console with a separate, minimal mobile data source.
import { createHash } from 'node:crypto';
import { createReadStream, statSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { WebSocketServer } from 'ws';
const linux = process.env.AGLIT_UNKERNEL === '1';
const local = linux ? {name:'',ask:async()=>{throw Error('This instance only uses on-device inference.')}} : (await import('./local-model.cjs')).default;
import { context, fields, initial, valid } from './project.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(here, '../../..');
const output = join(homedir(), '.aglit-ai/development/try-room');
const dist = join(output, 'console');
const revision = readFileSync(join(output, 'revision'), 'utf8').trim();
const port = linux ? 43770 : 43768;
const origins = new Map([['127.0.0.1:' + port, 'http://127.0.0.1:' + port]]);
if (process.env.TRY_ORIGIN) {
  const url = new URL(process.env.TRY_ORIGIN);
  if (url.protocol !== 'https:' || url.origin !== process.env.TRY_ORIGIN || !url.hostname.endsWith('.ts.net')) {
    throw Error('Expected the existing HTTPS Tailscale origin');
  }
  origins.set(url.host, url.origin);
}

const mobile = join(root, 'packages/mobile-app/on-device-computer');
const stub = join(here, 'no-native.ts');
const bundle = await build({
  absWorkingDir: here, entryPoints: ['bridge.ts', 'shell.ts'], outdir: 'bundle',
  platform: 'browser', target: 'es2022', write: false, bundle: true, minify: true, jsx: 'automatic',
  define: {TRY_LINUX: JSON.stringify(linux), 'process.env.NODE_ENV': '"production"', TRY_MODEL: JSON.stringify(local.name || ''), TRY_ORIGIN: JSON.stringify(process.env.TRY_ORIGIN || '')},
  alias: {'node:zlib': join(mobile, 'unsupportedCompression.ts')},
  plugins: [{name: 'browser-room', setup(builder) {
    builder.onResolve({filter: /^@aglit-ai\/types\/generated\/runtime-api-types$/},
      () => ({path: join(root, 'packages/types/src/generated/runtime-api-types.ts')}));
    builder.onResolve({filter: /^(@aglit-ai\/types(\/pipeline-native-execution)?|react-native|expo-application)$/}, () => ({path: stub}));
    builder.onResolve({filter: /^\.\/(accountServer|mobileSsh|nativeProjectDirectory|mobileModelSelection)$/}, () => ({path: stub}));
    builder.onResolve({filter: /^\.\/folderSyncStorage$/}, () => ({path: join(mobile, 'mobileProjectDrive.ts')}));
  }}],
});
const html = readFileSync(join(dist, 'index.html'), 'utf8')
  .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/ig, '')
  .replace('<head>', '<head><script src="/bridge.js"></script>');
const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  .map(match => "'sha256-" + createHash('sha256').update(match[1].replace(/\r\n/g, '\n')).digest('base64') + "'").join(' ');
const assets = new Map([['/', {type: 'text/html; charset=utf-8', bytes: html}]]);
for (const {path, contents} of bundle.outputFiles) assets.set(path.slice(path.lastIndexOf('/')), {type:'text/javascript', bytes:contents});
const types = new Map(Object.entries({
  '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.png':'image/png', '.webp':'image/webp',
  '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif', '.woff':'font/woff', '.woff2':'font/woff2', '.ttf':'font/ttf',
}));
for (const dir of ['', 'assets', 'icons']) {
  for (const entry of readdirSync(join(dist, dir), {withFileTypes: true})) {
    const type = types.get(extname(entry.name));
    if (entry.isFile() && type && (dir === 'assets' || type.startsWith('image/'))) {
      assets.set(join('/', dir, entry.name), {type, file: join(dist, dir, entry.name)});
    }
  }
}

if (linux) {
  const runtime = join(homedir(),'.aglit-ai/development/unkernel');
  for(const [url,file,hash] of [
    ['/kernel/alpine.erofs','v0.3.0-261211-8c60aa6/alpine.erofs','562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc'],
    ['/kernel/extras.apk','extras.apk','6639907b8f56df44fa49efae5f28bdccd51af63db3b8e829d14ae480901a23bb'],
  ]) {
    const bytes=readFileSync(join(runtime,file));
    if(createHash('sha256').update(bytes).digest('hex')!==hash) throw Error(file);
    assets.set(url,{bytes,type:'application/octet-stream'});
  }
  const desktop=join(runtime,'desktop.erofs');
  assets.set('/kernel/desktop.erofs',{type:'application/octet-stream',file:desktop,size:statSync(desktop).size});
  assets.set('/chromium.mjs',{type:'text/javascript',file:join(here,'chromium.mjs')});
  const compositor=join(runtime,'wland/package/dist');
  for(const name of readdirSync(compositor)){
    if(!/\.(mjs|wasm)$/.test(name) || ['cli.mjs','index.mjs'].includes(name)) continue;
    assets.set('/wland/'+name,{type:name.endsWith('.wasm')?'application/wasm':'text/javascript',file:join(compositor,name)});
  }
  const sdk = join(homedir(),'.aglit-ai/development/unkernel/package/dist');
  assets.set('/unkernel.mjs',{type:'text/javascript',file:join(here,'unkernel.mjs')});
  for (const dir of ['', '_chunks']) {
    for (const name of readdirSync(join(sdk,dir))) {
      if (!/\.(mjs|wasm)$/.test(name) || /^(node|cli)/.test(name)) continue;
      assets.set(join('/kernel',dir,name),{type:name.endsWith('.wasm')?'application/wasm':'text/javascript',file:join(sdk,dir,name)});
    }
  }
}

const server = createServer((req, res) => {
  const origin = origins.get(req.headers.host);
  const path = req.url.split('?')[0];
  const asset = assets.get(path);
  if (!origin || !['GET','HEAD'].includes(req.method) || !asset) {
    res.writeHead(404);
    return res.end();
  }
  let policy = "default-src 'none'; script-src 'self' " + hashes + "; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' blob: " +
    origin.replace(/^http/, 'ws') + "; worker-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
  if(linux) {
    policy = policy.replace("worker-src 'self'", "worker-src 'self' blob:").replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'");
    res.setHeader('Cross-Origin-Opener-Policy','same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
  }
  let range;
  if (linux && path.endsWith('.erofs')) {
    res.setHeader('Accept-Ranges','bytes');
    if (req.headers.range) {
      const match=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
      const size=asset.size ?? asset.bytes.length;
      const start=Number(match?.[1]), end=Math.min(Number(match?.[2] || size-1),size-1);
      if (!match || start>end) return res.writeHead(416).end();
      range={start,end};
      res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+size);
    }
    res.setHeader('Content-Length',range ? range.end-range.start+1 : asset.size ?? asset.bytes.length);
  }
  res.writeHead(range?206:200, {
    'Content-Type': asset.type, 'Cache-Control': path.startsWith('/assets/') ? 'private, max-age=3600' : 'no-store',
    'Content-Security-Policy': path === '/shell.js' ? "default-src 'none'; connect-src 'none'" : policy,
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Console-Revision': revision,
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), payment=()',
  });
  if (req.method === 'HEAD') res.end();
  else if (asset.file) createReadStream(asset.file,range).on('error', () => res.destroy()).pipe(res);
  else res.end(range ? asset.bytes.subarray(range.start,range.end+1) : asset.bytes);
});

const rooms = new Map();
const wss = new WebSocketServer({noServer:true, maxPayload:65536, perMessageDeflate:false});
server.on('upgrade', (req, socket, head) => {
  const origin = origins.get(req.headers.host);
  if(linux && req.url==='/wisp/' && req.headers.host==='127.0.0.1:43770' && origin===req.headers.origin)
    return upgradeReader(req,socket,head);
  if (!origin || origin !== req.headers.origin || req.url !== '/sync' || wss.clients.size >= 64) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
});

function send(ws, message) {
  if (ws.bufferedAmount > 65536) return ws.terminate();
  if (ws.readyState === 1) ws.send(JSON.stringify(message));
}
function broadcast(room, message) {
  for (const peer of room.users) send(peer, message);
}

wss.on('connection', ws => {
  let room, key, turn, credit = 15, tick = Date.now();
  const timeout = setTimeout(() => ws.terminate(), 15000);
  ws.alive = true;
  ws.on('pong', () => ws.alive = true);
  ws.on('error', () => ws.terminate());
  ws.on('message', (raw, binary) => {
    const now = Date.now();
    credit = Math.min(15, credit + (now - tick) / 250) - 1;
    tick = now;
    if (binary || credit < 0) return ws.close(1008);
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return ws.close(1008); }
    if (!msg || typeof msg !== 'object') return ws.close(1008);
    if (!room) {
      if (msg.type !== 'join' || typeof msg.key !== 'string' || !/^[0-9a-f]{48}$/.test(msg.key)) return ws.close(1008);
      key = msg.key;
      const previous = rooms.get(key);
      if ((!previous && rooms.size >= 128) || previous?.users.size >= 8) return ws.close(1013);
      room = previous || {users:new Set(), data:{...initial}, revisions:Object.fromEntries(fields.map(f => [f,0]))};
      clearTimeout(timeout);
      clearTimeout(room.cleanup);
      rooms.set(key, room);
      room.users.add(ws);
      send(ws, {type:'welcome', data:room.data, revisions:room.revisions});
      return broadcast(room, {type:'presence', count:room.users.size});
    }

    const {type, id, field, value} = msg;
    if (!Number.isSafeInteger(id)) return ws.close(1008);
    if (type === 'edit') {
      if (!valid(field, value)) return send(ws, {id, error:'Unsupported field or value.'});
      if (room.revisions[field] !== msg.revision) return send(ws, {id, error:'Files changed in another tab. Reload the latest version before saving.'});
      room.data[field] = value;
      broadcast(room, {type:'update', field, value, revision:++room.revisions[field]});
      return send(ws, {id, ok:true});
    }
    if (type === 'cancel') {
      if (turn?.id === id) turn.abort();
      return;
    }
    if (type !== 'ask') return ws.close(1008);
    if (turn) return send(ws, {id, error:'Wait for the current response.'});
    turn = new AbortController();
    turn.id = id;
    // Questions and proposals are private to the requesting socket. Only confirmed values are shared.
    local.ask({request:msg.request, context:context(room.data)}, turn.signal)
      .then(result => send(ws, {id, result}), error => send(ws, {id, error:error.message}))
      .finally(() => { turn = null; });
  });
  ws.on('close', () => {
    clearTimeout(timeout);
    turn?.abort();
    if (!room) return;
    room.users.delete(ws);
    if (room.users.size) broadcast(room, {type:'presence', count:room.users.size});
    else room.cleanup = setTimeout(() => rooms.delete(key), 10 * 60_000);
  });
});
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) ws.terminate();
    else { ws.alive = false; ws.ping(); }
  }
}, 30000).unref();
server.listen(port, '127.0.0.1', () => console.log('Try Dev', revision, local.name || 'Browser only'));
