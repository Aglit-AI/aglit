'use strict';
const crypto = require('node:crypto');

// Dev-only: open pages survive a blue-green flip of the dev web or API backends.
//
// Flip contract: docs/development/dev-backend-flip-contract.md
// - A retiring web backend receives IPC {type: 'shutdown'} from its supervisor. This
//   plugin then broadcasts the HMR custom event `aglit:dev-backend-draining`. A page that
//   saw it reconnects HMR to the replacement backend instead of reloading, as long as the
//   replacement serves the same optimized dependencies (same browserHash).
// - Any other HMR loss (crash, configuration reload) keeps Vite's full reload, but the
//   page's drafts and scroll positions are restored from sessionStorage afterwards.
// - A proxied API request that failed before any response byte is retried here when it
//   has no body (GET/HEAD/OPTIONS). Everything else becomes
//   503 + `X-Aglit-Dev-Unavailable: refused|upstream`, never Vite's bare 502.
// Nothing here touches authentication, request signing or payload encryption: proxied
// requests are re-sent byte for byte, and only when the upstream never answered them.
const DRAIN_EVENT = 'aglit:dev-backend-draining';
const STATE_PATH = '__aglit_dev_flip';
const RETRY_WINDOW_MS = 10_000;
const RETRYABLE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ECONNABORTED', 'ETIMEDOUT', 'EHOSTUNREACH']);
const BACKEND_ID = crypto.randomBytes(8).toString('hex');

const bodyless = req => ['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
  !req.headers['transfer-encoding'] && !(Number(req.headers['content-length']) > 0);

function onProxyError(proxy, error, req, res) {
  // WebSocket proxy errors pass a socket; the page's own reconnect handles those.
  if (!res || !('req' in res) || res.headersSent || res.writableEnded) return;
  if (!res.socket || res.socket.destroyed) return;
  const startedAt = req.aglitDevRetryStartedAt ??= Date.now();
  const attempt = req.aglitDevRetryAttempt = (req.aglitDevRetryAttempt ?? 0) + 1;
  if (bodyless(req) && RETRYABLE_CODES.has(error?.code) && Date.now() - startedAt < RETRY_WINDOW_MS) {
    // Vite's own error listener runs right after this one and would answer 502.
    const writeHead = res.writeHead;
    res.writeHead = function suppressedWriteHead() { res.writeHead = writeHead; return {end() {}}; };
    setImmediate(() => { res.writeHead = writeHead; });
    const delay = Math.min(1500, 100 * 2 ** (attempt - 1)) * (0.5 + Math.random());
    setTimeout(() => {
      if (res.headersSent || res.writableEnded || !res.socket || res.socket.destroyed) return;
      proxy.web(req, res);
    }, delay).unref();
    return;
  }
  const body = 'Aglit Dev backend is switching. Try again shortly.\n';
  res.writeHead(503, {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store',
    'retry-after': '1',
    // `refused`: the upstream never accepted the connection, so the request was not delivered.
    'x-aglit-dev-unavailable': error?.code === 'ECONNREFUSED' ? 'refused' : 'upstream', 'content-length': Buffer.byteLength(body)});
  res.end(body);
}

const withRetry = options => {
  const object = typeof options === 'string' ? {target: options, changeOrigin: true} : options;
  if (!object || object.aglitDevFlipResilience) return options;
  const configure = object.configure;
  return {...object, aglitDevFlipResilience: true, configure(proxy, resolved) {
    proxy.on('error', (error, req, res) => onProxyError(proxy, error, req, res));
    configure?.(proxy, resolved);
  }};
};

// Runs synchronously in <head> before any module: keeps every module URL in the
// resource timing buffer (the HMR reconnect re-warms them) and restores saved UI state.
const EARLY_SCRIPT = String.raw`(()=>{try{performance.setResourceTimingBufferSize(100000)}catch{}
const KEY='aglit-dev-flip-state',MAX_AGE=90000;
const cssEscape=v=>window.CSS&&CSS.escape?CSS.escape(v):String(v).replace(/["\\]/g,'\\$&');
const keyOf=el=>{const parts=[];for(let e=el;e&&e.nodeType===1&&e!==document.documentElement;e=e.parentElement){
if(e.id&&!/^[:\d_]|[«»:]/.test(e.id)){parts.unshift('#'+cssEscape(e.id));break}
let part=e.tagName.toLowerCase();const t=e.getAttribute('data-testid'),l=e.getAttribute('aria-label'),n=e.getAttribute('name');
if(t)part+='[data-testid="'+cssEscape(t)+'"]';else if(l)part+='[aria-label="'+cssEscape(l)+'"]';else if(n)part+='[name="'+cssEscape(n)+'"]';
else if(e.parentElement){const same=[...e.parentElement.children].filter(c=>c.tagName===e.tagName);if(same.length>1)part+=':nth-of-type('+(same.indexOf(e)+1)+')'}
parts.unshift(part)}return parts.join('>')};
const sensitive=el=>{const a=(el.getAttribute('autocomplete')||'')+' '+(el.type||'');return /password|one-time-code|cc-|hidden|file/i.test(a)||el.closest('[data-aglit-sensitive]')};
const FIELDS='textarea,input:not([type]),input[type=text],input[type=search],input[type=url],input[type=email],input[type=number],input[type=tel],[contenteditable=""],[contenteditable=true],[contenteditable=plaintext-only]';
const capture=reason=>{const fields=[],scroll=[];
for(const el of document.querySelectorAll(FIELDS)){if(fields.length>=40||el.disabled||el.readOnly||sensitive(el))continue;
const value=el.isContentEditable?el.textContent||'':el.value;if(!value||value.length>20000)continue;fields.push([keyOf(el),value,el.isContentEditable?1:0])}
for(const el of document.querySelectorAll('body *')){if(scroll.length>=40)break;if(el.scrollTop>0||el.scrollLeft>0)
scroll.push([keyOf(el),el.scrollTop,el.scrollLeft,el.scrollHeight-el.scrollTop-el.clientHeight<4?1:0])}
const focus=document.activeElement&&document.activeElement!==document.body?keyOf(document.activeElement):'';
return {at:Date.now(),href:location.href,reason,x:scrollX,y:scrollY,fields,scroll,focus,dialogs:[...document.querySelectorAll('[role=dialog][aria-label],[role=alertdialog][aria-label]')].map(d=>d.getAttribute('aria-label')).slice(0,8)}};
let armed='';
const save=reason=>{armed=reason;try{sessionStorage.setItem(KEY,JSON.stringify(capture(reason)))}catch{}};
const disarm=()=>{armed='';try{sessionStorage.removeItem(KEY)}catch{}};
addEventListener('pagehide',()=>{if(armed)save(armed)});
window.__aglitDevFlip={save,disarm};
let saved;try{saved=JSON.parse(sessionStorage.getItem(KEY)||'null');sessionStorage.removeItem(KEY)}catch{}
if(!saved||Date.now()-saved.at>MAX_AGE||saved.href!==location.href)return;
const setField=(el,value,editable)=>{if(editable){if(el.textContent)return true;el.focus?.();el.textContent=value;el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:value}));return true}
if(el.value)return true;const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));return true};
let fields=saved.fields||[],scroll=saved.scroll||[],windowScroll=saved.x||saved.y?[saved.x,saved.y]:null,focus=saved.focus,userMoved=false;
for(const type of ['wheel','touchstart','keydown','mousedown'])addEventListener(type,()=>{userMoved=true},{capture:true,once:true,passive:true});
const find=key=>{try{return document.querySelector(key)}catch{return null}};
const step=()=>{fields=fields.filter(([key,value,editable])=>{const el=find(key);return !(el&&setField(el,value,editable))});
if(!userMoved){scroll=scroll.filter(([key,top,left,bottom])=>{const el=find(key);if(!el)return true;const target=bottom?el.scrollHeight:top;
const max=el.scrollHeight-el.clientHeight;if(bottom?max<=0:max<top-1)return true;el.scrollTop=target;el.scrollLeft=left;return false});
if(windowScroll&&document.documentElement.scrollHeight-innerHeight>=windowScroll[1]-1){scrollTo(windowScroll[0],windowScroll[1]);windowScroll=null}}
if(focus){const el=find(focus);if(el){el.focus?.({preventScroll:true});focus=''}}
return !fields.length&&(userMoved||!scroll.length&&!windowScroll)};
const started=Date.now();const tick=()=>{if(step()||Date.now()-started>20000){if(fields.length||scroll.length)console.info('[aglit-dev] Restored most page state after a dev reload; could not place',fields.length,'fields and',scroll.length,'scroll positions');
else console.info('[aglit-dev] Restored drafts and scroll positions after a dev reload ('+saved.reason+')');
if(saved.dialogs?.length)console.info('[aglit-dev] Dialogs open before the reload:',saved.dialogs.join(', '));return}setTimeout(tick,150)};
addEventListener('DOMContentLoaded',()=>setTimeout(tick,0),{once:true});})();`;

// Appended to Vite's own client module so it can reach the client's transport and message
// handler. Every identifier is checked first, so a Vite upgrade falls back to Vite's reload.
// Every `location.reload()` in Vite's client (full-reload payload, reconnect after a lost
// socket, circular-import HMR failure, error overlay) is routed to __aglitDevReload, which
// shows a "Reload" banner instead of reloading under an agent mid-test. Opt back into
// automatic reloads with AGLIT_VITE_AUTO_RELOAD=1 or localStorage aglit-dev-auto-reload=1.
const clientAppend = autoReload => String.raw`
function __aglitDevReload() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  let auto = ${autoReload ? 'true' : 'false'};
  try { auto = auto || localStorage.getItem('aglit-dev-auto-reload') === '1'; } catch {}
  if (auto) { window.__aglitDevFlip?.save?.('vite-reload'); window.location.reload(); return; }
  window.__aglitDevFlip?.disarm?.();
  window.__aglitDevReloadPending = (window.__aglitDevReloadPending || 0) + 1;
  console.info('[aglit-dev] Dev code changed in a way HMR cannot apply; not reloading automatically. Use the Reload banner.');
  if (document.getElementById('aglit-dev-reload-banner')) return;
  const show = () => {
    const bar = document.createElement('div');
    bar.id = 'aglit-dev-reload-banner';
    bar.setAttribute('role', 'status');
    bar.setAttribute('data-aglit-dev-reload-banner', '');
    bar.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483647;display:flex;gap:8px;align-items:center;' +
      'padding:6px 8px 6px 12px;border-radius:8px;background:rgba(24,24,27,.92);color:#fafafa;font:12px/1.4 system-ui,sans-serif;' +
      'box-shadow:0 2px 8px rgba(0,0,0,.3);pointer-events:auto';
    const text = document.createElement('span');
    text.textContent = 'Dev code changed';
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.textContent = 'Reload';
    reload.style.cssText = 'border:0;border-radius:6px;padding:3px 10px;background:#fafafa;color:#18181b;font:inherit;cursor:pointer';
    reload.onclick = () => { window.__aglitDevFlip?.save?.('dev-reload-banner'); window.location.reload(); };
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss dev reload notice');
    close.textContent = '×';
    close.style.cssText = 'border:0;background:transparent;color:#a1a1aa;font:14px/1 system-ui;cursor:pointer;padding:0 4px';
    close.onclick = () => bar.remove();
    bar.append(text, reload, close);
    document.body.appendChild(bar);
  };
  if (document.body) show(); else addEventListener('DOMContentLoaded', show, {once: true});
}
;(() => {
  if (typeof window === 'undefined' || !hasDocument) return;
  const flipState = () => window.__aglitDevFlip;
  const canReconnect = typeof transport !== 'undefined' && typeof createHMRHandler === 'function' && typeof handleMessage === 'function' &&
    typeof wsToken === 'string';
  const hot = createHotContext('/@aglit/dev-flip');
  const stateUrl = new URL(base + '${STATE_PATH}', location.origin).href;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const readState = async () => {
    try {
      const response = await fetch(stateUrl, {cache: 'no-store', credentials: 'omit'});
      return response.ok ? await response.json() : null;
    } catch { return null; }
  };
  let current;
  let draining = false;
  let connected;
  hot.on('vite:ws:connect', () => {
    connected?.();
    if (!current) void readState().then(state => { current ||= state; });
  });
  hot.on('${DRAIN_EVENT}', () => { draining = true; });
  hot.on('vite:beforeFullReload', () => flipState()?.save('vite-full-reload'));
  // Re-request every module this page loaded so the new backend's graph knows the
  // importers and HMR boundaries, exactly as a page load would have.
  const warm = async () => {
    const urls = new Set();
    for (const entry of performance.getEntriesByType('resource')) {
      if (!['script', 'link', 'css', 'other'].includes(entry.initiatorType)) continue;
      let url;
      try { url = new URL(entry.name); } catch { continue; }
      if (url.origin !== location.origin || /\/api\/|__vite_hmr|__aglit|\.html$/.test(url.pathname)) continue;
      if (!/\.(?:[cm]?[jt]sx?|css|svg|json)$|\/@(?:id|fs|vite|react-refresh)|\/node_modules\//.test(url.pathname)) continue;
      url.searchParams.delete('t');
      urls.add(url.href);
    }
    const queue = [...urls];
    await Promise.all(Array.from({length: 6}, async () => {
      for (let url; (url = queue.shift());) {
        try { await (await fetch(url, {cache: 'no-store', credentials: 'same-origin'})).arrayBuffer(); } catch {}
      }
    }));
    return urls.size;
  };
  hot.on('vite:ws:disconnect', async () => {
    if (willUnload) return;
    const flip = draining;
    draining = false;
    if (!canReconnect || !current) { flipState()?.save('vite-disconnect'); return; }
    flipState()?.save(flip ? 'vite-flip' : 'vite-disconnect');
    let next;
    for (let delay = 100, deadline = Date.now() + 120_000; Date.now() < deadline; delay = Math.min(delay * 2, 2000)) {
      next = await readState();
      // A drain announces a replacement; any other loss (tunnel blip, sleep, restart)
      // reconnects to whichever backend answers.
      if (next && (!flip || next.backend !== current.backend)) break;
      next = undefined;
      await sleep(delay * (0.5 + Math.random()));
    }
    if (!next || next.browserHash !== current.browserHash) {
      console.info('[aglit-dev] Dev backend serves different dependencies or did not return; reload needed');
      return;
    }
    // Each Vite server checks its own WebSocket token; adopt the new backend's.
    const opened = new Promise(resolve => {
      connected = () => resolve(true);
      setTimeout(() => resolve(false), 10_000);
    });
    try {
      wsToken = next.wsToken;
      await transport.connect(createHMRHandler(handleMessage));
    } catch {
      return;
    }
    // Vite's direct-host fallback can swallow a failed connect; only a real open counts.
    if (!(await opened)) {
      console.info('[aglit-dev] Could not reconnect HMR to the new dev backend; reloading with saved state');
      return;
    }
    connected = undefined;
    const restarted = next.backend !== current.backend;
    current = next;
    flipState()?.disarm();
    console.info('[aglit-dev] HMR reconnected without reloading' + (restarted ? ' to a new dev backend' : ''));
    if (restarted) void warm().then(count => console.debug('[aglit-dev] Re-warmed', count, 'modules on the new dev backend'));
    // An unannounced restart may have missed edits made while it was down.
    if (restarted && !flip) __aglitDevReload();
    // Vite awaits this listener before its own reload; never settling keeps the page.
    return new Promise(() => {});
  });
})();
`;

function devFlipResilience() {
  return {
    name: 'aglit-dev-flip-resilience',
    apply: 'serve',
    config(config) {
      const proxy = config.server?.proxy;
      if (proxy) for (const key of Object.keys(proxy)) proxy[key] = withRetry(proxy[key]);
    },
    configureServer(server) {
      const hot = server.environments?.client?.hot ?? server.ws;
      const onMessage = message => {
        if (message?.type !== 'shutdown') return;
        try { hot.send({type: 'custom', event: DRAIN_EVENT, data: {}}); } catch {}
      };
      if (process.send) {
        process.on('message', onMessage);
        server.httpServer?.once('close', () => process.off('message', onMessage));
      }
      server.middlewares.use((req, res, next) => {
        const pathname = String(req.url || '').split('?')[0];
        if (!pathname.endsWith('/' + STATE_PATH)) { next(); return; }
        // The HMR token guards against cross-site WebSocket hijacking. Hand it only to the
        // page's own origin, exactly like /@vite/client does, and never with CORS headers.
        const site = req.headers['sec-fetch-site'];
        if (site && site !== 'same-origin' && site !== 'none') { res.writeHead(403).end(); return; }
        const optimizer = server.environments?.client?.depsOptimizer;
        res.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store', 'vary': 'sec-fetch-site'});
        res.end(JSON.stringify({backend: BACKEND_ID, browserHash: optimizer?.metadata?.browserHash ?? null,
          wsToken: server.config.webSocketToken}));
      });
    },
    transformIndexHtml: {order: 'pre', handler: () => [{tag: 'script', injectTo: 'head-prepend', children: EARLY_SCRIPT}]},
    transform(code, id) {
      if (!/[\\/]vite[\\/]dist[\\/]client[\\/]client\.mjs(?:\?|$)/.test(id)) return undefined;
      // The reconnect adopts the replacement backend's WebSocket token.
      const patched = code.replace(/\bconst wsToken = /, 'let wsToken = ').replace(/\blocation\.reload\(\)/g, '__aglitDevReload()');
      return {code: patched + clientAppend(process.env.AGLIT_VITE_AUTO_RELOAD === '1'), map: null};
    },
  };
}

module.exports = {devFlipResilience, DRAIN_EVENT};
