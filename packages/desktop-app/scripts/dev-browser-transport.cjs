'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const prefix = '/__aglit/dev-browser';

// A transport for the existing app, not another UI or an authorization exception.
function devBrowserTransport(env = process.env) {
  if (!env.AGLIT_DEV_COMPUTER_USE_ROOT) return { name: 'aglit-dev-browser-transport-disabled' };
  if (['AGLIT_MANAGED_DEVICE','AGLIT_LOCAL_GUEST','AGLIT_MANAGED_RUNTIME','AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER'].some(key=>env[key]==='1'))
    throw Error('Dev browser transport requires the original source development host');
  const sourceRoot = path.resolve(__dirname, '../../..');
  const readOwner = () => require('../shared/computer-use-development.cjs').readComputerUseDevelopment(env);
  const owner = readOwner();
  if (!owner || owner.sourceRoot !== sourceRoot) throw Error('Original source Dev profile required');
  const configPath = path.join(owner.profile, 'ipc/sdk-ipc.json');
  const sdk = createRequire(path.join(sourceRoot, 'package.json'))('@aglit-ai/sdk');
  const tokenHash = () => crypto.createHash('sha256').update(JSON.parse(fs.readFileSync(configPath, 'utf8')).token).digest('hex');
  let binding = null;
  let ticket = crypto.randomBytes(32).toString('hex');
  const session = crypto.randomBytes(32).toString('hex');
  let redeemed = false, ticketUntil = 0, sessionUntil = 0, origin;
  const json = (res, status, body) => { res.writeHead(status, {'content-type':'application/json','cache-control':'no-store'}); res.end(JSON.stringify(body ?? null)); };
  const validOwner = () => {
    const current = readOwner();
    if (current?.profile !== owner.profile || current.sourceRoot !== sourceRoot) return false;
    const currentHash = tokenHash();
    binding ??= currentHash;
    return currentHash === binding;
  };
  const cookieName = () => 'aglit_dev_browser_' + new URL(origin).port;
  const validSession = req => Date.now() < sessionUntil && validOwner() &&
    String(req.headers.cookie || '').split(/;\s*/).includes(`${cookieName()}=${session}`);
  const localRequest = req => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
    req.headers.host === new URL(origin).host;
  const nativePath = value => {
    if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) throw Object.assign(Error('Relative API path required'), { httpStatus: 400 });
    const url = new URL(value, 'http://native.invalid');
    if (url.origin !== 'http://native.invalid' || url.hash) throw Object.assign(Error('Relative API path required'), { httpStatus: 400 });
    const pathname = url.pathname.replace(/^\/api\//, '/');
    // Native SDK management is not Electron's canonical API bridge.
    if (pathname === '/computer-use' || pathname.startsWith('/computer-use/')) throw Object.assign(Error('Native process management is unavailable in browser'), { httpStatus: 403 });
    return pathname + url.search;
  };
  const body = async req => {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 4 * 1024 * 1024) throw Error('Bounded API input required'); chunks.push(chunk); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  };
  const mintLink = () => { ticket = crypto.randomBytes(32).toString('hex'); redeemed = false; ticketUntil = Date.now() + 60000; return `${origin}/#__aglit_browser=${ticket}`; };
  const bootstrap = `(()=>{
    if(window.electronAPI)return;
    const base=${JSON.stringify(prefix)};
    const value=location.hash.startsWith('#__aglit_browser=')?location.hash.slice('#__aglit_browser='.length):'';
    if(value)history.replaceState(null,'',location.pathname+location.search);
    const ready=(value?fetch(base+'/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ticket:value})}):fetch(base+'/session')).then(r=>{if(!r.ok)throw Error('Open the existing app with its current Dev browser link');});
    const request=async input=>{await ready;const r=await fetch(base+'/api',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)});const data=await r.json();if(!r.ok)throw Object.assign(Error(data.error||'Dev API request failed'),{status:r.status});return data;};
    window.__API_BASE_URL__=location.origin;
    window.electronAPI=Object.freeze({platform:${JSON.stringify(process.platform)},isDev:true,runtimeApiBaseUrl:location.origin,
      invoke:(channel,input)=>{if(channel!=='api')return Promise.reject(Error('Native window operation unavailable in browser'));return request(input);},
      terminalControls:{request:async input=>{try{return{status:200,data:await request(input)}}catch(error){return{status:error.status||502,data:{error:error.message}}}}}
    });
  })();`;
  return {
    name: 'aglit-dev-browser-transport', enforce: 'pre',
    configureServer(server) {
      server.httpServer.once('close',()=>{ sessionUntil = 0; redeemed = true; });
      server.httpServer.once('listening', () => {
        const address = server.httpServer.address();
        origin = `http://127.0.0.1:${address.port}`;
        console.info(`[Dev browser] Existing app: ${mintLink()}`);
      });
      server.middlewares.use(async (req, res, next) => {
        const pathname = new URL(req.url || '/', 'http://local.invalid').pathname;
        const bridge = pathname.startsWith(prefix+'/');
        const api = /^\/(?:api\/)?(?:agents|chats|system|oauth|workspaces|sessions|session-assets|session-resources|terminal|voice|user|subscription)(?:\/|$)/.test(pathname);
        if (!bridge && !api) return next();
        try {
          if (!origin || !localRequest(req)) return bridge ? json(res,403,{error:'original_dev_origin_required'}) : next();
          if (bridge && (req.headers.origin && req.headers.origin !== origin || ['cross-site','same-site'].includes(req.headers['sec-fetch-site']))) return json(res,403,{error:'original_dev_origin_required'});
          // A fresh link never restarts Vite or the app. Only an existing native
          // SDK owner can mint it; the browser never receives that credential.
          if (pathname === prefix+'/link' && req.method === 'GET') {
            const provided = req.headers['x-aglit-sdk-authorization'];
            if (req.headers.origin || typeof provided !== 'string' || !validOwner() ||
                crypto.createHash('sha256').update(provided).digest('hex') !== binding)
              return json(res,403,{error:'native_dev_owner_required'});
            return json(res,200,{url:mintLink()});
          }
          if (pathname === prefix+'/session' && req.method === 'POST') {
            if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(res,403,{error:'original_dev_origin_required'});
            const input = await body(req);
            if (redeemed || Date.now() > ticketUntil || !validOwner() || typeof input.ticket !== 'string' || !/^[a-f0-9]{64}$/.test(input.ticket) ||
                !crypto.timingSafeEqual(Buffer.from(ticket), Buffer.from(input.ticket))) return json(res,401,{error:'fresh_dev_browser_link_required'});
            redeemed = true; sessionUntil = Date.now() + 60 * 60 * 1000;
            res.setHeader('set-cookie',`${cookieName()}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600`);
            return json(res,200,{connected:true});
          }
          if (!validSession(req)) return bridge ? json(res,401,{error:'dev_browser_session_required'}) : next();
          if (req.headers.origin && req.headers.origin !== origin || ['cross-site','same-site'].includes(req.headers['sec-fetch-site'])) return json(res,403,{error:'original_dev_origin_required'});
          if (pathname === prefix+'/session' && req.method === 'GET') return json(res,200,{connected:true});
          if (pathname === prefix+'/api' && req.method === 'POST') {
            if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return json(res,403,{error:'original_dev_origin_required'});
            const input = await body(req);
            if (!input || Object.keys(input).some(key=>!['method','path','body'].includes(key)) || !['GET','POST','PUT','PATCH','DELETE','HEAD'].includes(input.method)) return json(res,400,{error:'canonical_api_request_required'});
            // Deliberate native app transport, matching Electron's existing API
            // bridge. Never resolve a default/packaged profile or fall back.
            const result = await sdk.callLocalSdkIpc({method:input.method,path:nativePath(input.path),body:input.body},{configPath});
            return json(res,200,result);
          }
          if (bridge) return json(res,404,{error:'unknown_dev_transport_operation'});
          // Preserve streaming, images and normal API semantics. Only the authenticated
          // existing app gets the server-held credential; native route gates still run.
          const config = JSON.parse(fs.readFileSync(configPath,'utf8'));
          const target = new URL(config.httpBaseUrl);
          if (target.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(target.hostname) || target.username || target.password || target.search || target.hash) throw Error('Original loopback API required');
          const headers = {'x-aglit-sdk-authorization':config.token};
          for (const key of ['content-type','accept','last-event-id','range']) if (typeof req.headers[key]==='string') headers[key]=req.headers[key];
          const upstream = http.request(new URL(nativePath(req.url), target), {method:req.method,headers}, response=>{
            res.statusCode=response.statusCode || 502;
            for(const key of ['content-type','content-length','content-encoding','cache-control','content-range'])if(response.headers[key])res.setHeader(key,response.headers[key]);
            response.pipe(res);
          });
          upstream.on('error',()=>{if(!res.headersSent)json(res,502,{error:'dev_api_unavailable'});else res.destroy();});
          res.once('close',()=>upstream.destroy());req.pipe(upstream);
        } catch (error) {
          const status = error.httpStatus ?? Number(/^HTTP ([45][0-9]{2}):/.exec(error.message || '')?.[1]);
          if (!res.headersSent) json(res, Number.isInteger(status) ? status : 502, {error:'dev_api_request_failed'}); else res.destroy();
        }
      });
    },
    transformIndexHtml: {order:'pre',handler:()=>[{tag:'script',injectTo:'head-prepend',children:bootstrap}]},
  };
}
module.exports = { devBrowserTransport };
