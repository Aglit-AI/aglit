/**
 * Generic loader for a project's own page, on an origin of its own: <page id>-page.aglit.ai.
 * It holds no project content. The page's service worker asks the Console that framed it for
 * every file, and the Console reads it from the computer over its encrypted channel.
 */
const PAGE_HOST = /^[a-f0-9]{32}-page\.aglit\.ai$/;
const CONSOLE_ORIGIN = 'https://console.aglit.ai';

const SHELL_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Project page</title>
<style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block;background:#000;color:#a3a3a3;font:14px system-ui}p{margin:0;position:absolute;inset:0;display:grid;place-items:center;text-align:center;padding:0 24px}[hidden]{display:none}</style>
</head><body><p id="status" role="status">Connecting…</p><script src="/_aglit/shell.js"></script></body></html>`;

const shellScript = (consoleOrigin: string) => `'use strict';
const status = document.getElementById('status');
const say = text => { status.hidden = !text; status.textContent = text; };
(async () => {
  if (window.parent === window) return say('Open this project in the Aglit Console.');
  if (!navigator.serviceWorker) return say('This browser cannot show the page here. Open the Console in Chrome, Edge or Safari.');
  // Every file request crosses here with its own reply port, so nothing is lost when the worker restarts.
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data?.type !== 'aglit-page-request' || !event.ports[0]) return;
    window.parent.postMessage(event.data, ${JSON.stringify(consoleOrigin)}, [event.ports[0]]);
  });
  navigator.serviceWorker.startMessages();
  await navigator.serviceWorker.register('/_aglit/worker.js', { scope: '/', updateViaCache: 'none' });
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
  const page = document.createElement('iframe');
  page.allow = 'autoplay; fullscreen; gamepad';
  const path = decodeURIComponent(location.hash.slice(1)) || '/';
  page.src = path.startsWith('/') && !path.startsWith('//') && !path.startsWith('/_aglit/') ? path : '/';
  page.addEventListener('load', () => say(''), { once: true });
  window.addEventListener('message', async event => {
    const port = event.ports[0];
    if (event.source !== parent || event.origin !== ${JSON.stringify(consoleOrigin)} ||
        event.data?.type !== 'aglit-project-control' || !port) return;
    const { operation, selector, text, code } = event.data;
    try {
      const win = page.contentWindow;
      const doc = page.contentDocument;
      if (!doc?.body || win.location.origin !== location.origin || win.location.pathname.startsWith('/_aglit/')) throw Error('Page unavailable');
      const describe = node => ({
        tag: node.localName, id: node.id, role: node.getAttribute('role'),
        label: node.getAttribute('aria-label'), text: node.innerText?.slice(0, 120),
        rect: node.getBoundingClientRect().toJSON()
      });
      let value;
      if (operation === 'snapshot') {
        value = { title: doc.title, width: win.innerWidth, height: win.innerHeight,
          text: doc.body.innerText.slice(0, 6000),
          controls: Array.from(doc.querySelectorAll('button,a[href],input:not([type=password]),textarea,select,[role],[contenteditable]'))
            .filter(node => node.getClientRects().length).slice(0, 60).map(describe) };
      } else if (operation === 'evaluate') {
        // Run only in the project realm. The Console separately confirms each expression.
        value = await win.eval(code);
      } else {
        const matches = doc.querySelectorAll(selector);
        const node = matches[0];
        if (matches.length !== 1 || !node.getClientRects().length || node.matches(':disabled,input[type=password],input[type=file]')) {
          throw Error('Select one visible enabled non-sensitive element');
        }
        if (operation === 'inspect') {
          const style = win.getComputedStyle(node);
          value = { ...describe(node), display: style.display, color: style.color, font: style.font };
        } else if (operation === 'click') {
          node.click();
          value = 'Click dispatched';
        } else if (operation === 'type') {
          if (!node.matches('textarea,input:not([type]),input[type=text],input[type=search],input[type=email],input[type=url]') || node.readOnly) throw Error('Select an editable text field');
          const proto = node.localName === 'textarea' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, text);
          node.dispatchEvent(new win.Event('input', { bubbles: true }));
          node.dispatchEvent(new win.Event('change', { bubbles: true }));
          value = 'Text entered';
        } else throw Error('Unknown operation');
      }
      const result = JSON.stringify({ ok: true, value });
      port.postMessage(result.length <= 32000 ? result : JSON.stringify({ error: 'Result too large. Narrow the query.' }));
    } catch (error) {
      port.postMessage(JSON.stringify({ error: String(error).slice(0, 500) }));
    } finally { port.close(); }
  });
  document.body.append(page);
})().catch(error => say('The page could not start: ' + error.message));`;

const WORKER_SCRIPT = `'use strict';
const FORWARD = ['accept', 'accept-language', 'range', 'if-range'];
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/_aglit/')) return;
  event.respondWith(answer(event.request, url).catch(error =>
    new Response(error.message, { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } })));
});
async function ask(request) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const shell = windows.find(client => new URL(client.url).pathname === '/_aglit/page');
  if (!shell) throw Error('Open this project in the Aglit Console.');
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { port1.close(); reject(Error('The computer did not answer in time.')); }, 45000);
    port1.onmessage = event => {
      clearTimeout(timer);
      port1.close();
      event.data.error ? reject(Error(event.data.error)) : resolve(event.data);
    };
    shell.postMessage({ type: 'aglit-page-request', request }, [port2]);
  });
}
async function answer(request, url) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Project pages are read only here.', { status: 405 });
  const headers = {};
  for (const name of FORWARD) if (request.headers.get(name)) headers[name] = request.headers.get(name);
  // Every use is confirmed by the computer first; an unchanged file is then not sent again.
  const cache = await caches.open('project-page');
  const whole = request.method === 'GET' && !headers.range;
  const kept = whole ? await cache.match(url.href) : undefined;
  if (kept) headers['if-none-match'] = kept.headers.get('etag');
  const reply = await ask({ method: request.method, path: url.pathname + url.search, headers });
  if (reply.status === 304 && kept) return kept;
  if (reply.status >= 300 && reply.status < 400 && reply.headers.location) return Response.redirect(new URL(reply.headers.location, url), reply.status);
  const response = new Response([204, 304].includes(reply.status) || request.method === 'HEAD' ? null : reply.body, { status: reply.status, headers: reply.headers });
  if (whole && reply.status === 200 && reply.headers.etag) await cache.put(url.href, response.clone()).catch(() => {});
  return response;
}`;

/** Answers for a project page host, or null for any other host. */
export function projectPageHostResponse(url: URL, host: { pattern: RegExp; consoleOrigin: string } = { pattern: PAGE_HOST, consoleOrigin: CONSOLE_ORIGIN }): Response | null {
  if (!host.pattern.test(url.hostname)) return null;
  const send = (body: string, type: string, csp: string, status = 200) => new Response(body, { status, headers: {
    'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': csp,
    // The worker script sits under /_aglit/ but answers for the whole page host.
    'Service-Worker-Allowed': '/',
  } });
  if (url.pathname === '/_aglit/page') return send(SHELL_HTML, 'text/html',
    `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; frame-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ${host.consoleOrigin}`);
  if (url.pathname === '/_aglit/shell.js') return send(shellScript(host.consoleOrigin), 'text/javascript', "default-src 'none'");
  if (url.pathname === '/_aglit/worker.js') return send(WORKER_SCRIPT, 'text/javascript', "default-src 'none'; connect-src 'self'");
  return send('Open this project in the Aglit Console.', 'text/plain', "default-src 'none'; frame-ancestors 'none'", 404);
}
