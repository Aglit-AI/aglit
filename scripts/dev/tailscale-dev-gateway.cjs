#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http2 = require('node:http2');
const http = require('node:http');
const net = require('node:net');
const tls = require('node:tls');
const {createGzip} = require('node:zlib');
const {createHash, X509Certificate} = require('node:crypto');
const {stripInlineDevSourcemap} = require('./strip-inline-dev-sourcemap.cjs');
const {serveEnvironment} = require('./private-web-environment.cjs');

const stagingProxyLimits = {finite: 48, assets: 16, events: 24, health: 4, upgrades: 16};
const stagingAssetQueueLimit = 32;
const stagingAssetWaitMs = 10_000;
const stagingRendererAsset = /^\/remote-access\/assets\/[A-Za-z0-9_-]{8}\.(?:js|css|woff2)$/;
const stagingWriteStallMs = 30_000;
const traceIntegerFields = new Set([
  'sequence', 'atMs', 'generation', 'webMs', 'documentStartedAt', 'phaseMs', 'ttfbMs',
  'htmlMs', 'assets', 'bytes', 'slowestAssetMs', 'assetWaitMs', 'assetBodyMs', 'code', 'status',
]);
function validMobileStartupTrace(detail) {
  return Object.keys(detail).sort().join(',') === 'events,kind,launch,source,startedAt' &&
    (detail.source === 'native' || detail.source === 'web-only') &&
    typeof detail.launch === 'string' && /^[a-z0-9]{8,16}$/.test(detail.launch) &&
    Number.isSafeInteger(detail.startedAt) &&
    Array.isArray(detail.events) && detail.events.length > 0 && detail.events.length <= 10 &&
    detail.events.every(entry => entry && typeof entry === 'object' &&
      Number.isSafeInteger(entry.sequence) && entry.sequence > 0 && entry.sequence <= 72 &&
      Number.isSafeInteger(entry.atMs) && entry.atMs >= 0 && entry.atMs <= 182_000 &&
      typeof entry.stage === 'string' && /^[a-z][a-z0-9-]{1,63}$/.test(entry.stage) &&
      Object.entries(entry).every(([key, value]) => {
        if (traceIntegerFields.has(key)) return Number.isSafeInteger(value);
        if (key === 'reload' || key === 'handoff') return typeof value === 'boolean';
        if (key === 'document') return typeof value === 'string' && /^[a-z0-9]{8,16}$/.test(value);
        return key === 'stage';
      }));
}

const safeDevApiReads = new Set([
  '/health', '/api/users/me', '/api/users/me/devices', '/api/users/me/chat-stars',
  '/api/users/me/push/devices', '/api/companies/me/team-invitations',
  '/api/team/access', '/api/team/account-pool',
]);

function pipeStagingResponse(body, response, cancel) {
  let timer;
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  body.on('pause', () => {
    if (!timer && !body.readableEnded && !response.destroyed) {
      timer = setTimeout(cancel, stagingWriteStallMs);
      timer.unref();
    }
  });
  body.on('resume', clear);
  body.once('end', clear);
  response.once('close', clear);
  response.once('finish', clear);
  body.pipe(response);
}

const { matchRemoteBrowserRoute } = require('../../packages/server/src/console-routes.generated.cjs');
const accountConsolePage = /^\/(?:chats|tasks|pipelines|settings|agents|setup)(?:\/[^/.\x5c]+)*\/?$/i;

function browserConsoleRoute(request, host) {
  if (!/^(?:console\.)?(?:dev|staging)\.aglit\.ai$/.test(host)) return null;
  if (!['GET', 'HEAD'].includes(request.method) || !/^\/(?![/\\])/.test(request.url)) return null;
  if (request.headers.upgrade || request.headers['x-aglit-mobile-client'] === '1') return null;

  // API calls and native WebViews keep their existing origin and transport.
  const destination = request.headers['sec-fetch-dest'];
  const accept = request.headers.accept;
  if (destination && !['document', 'iframe'].includes(destination) ||
      accept && !/(?:text\/html|application\/xhtml\+xml|\*\/\*)/i.test(accept)) return null;
  const url = new URL(request.url, 'https://' + host);
  if (url.host !== host || url.searchParams.get('client') === 'mobile' ||
      /Aglit-Mobile/i.test(String(request.headers['user-agent'] || ''))) return null;

  const hostname = url.hostname;
  const pathname = url.pathname;
  // An explicit sign-in belongs to the website. Rewriting it to /chats
  // sends signed-out browsers back through the same authorization redirect.
  const consoleLogin = hostname === 'console.dev.aglit.ai' &&
    ['/', '/index.html'].includes(pathname) && url.searchParams.get('login') === '1';
  if (consoleLogin || (['dev.aglit.ai', 'console.dev.aglit.ai'].includes(hostname) && pathname === '/login')) {
    url.searchParams.set('login', '1');
    return {redirect: 'https://dev.aglit.ai/' + url.search};
  }
  if (hostname.startsWith('console.') && ['/', '/index.html'].includes(pathname)) {
    // Serve Dev's browser entry through the same Worker shell as saved chats.
    const entry = hostname === 'console.dev.aglit.ai' ? '/chats' : '/remote-access/';
    return {upstreamPath: entry + url.search};
  }
  return null;
}

function routesToDevWebsite(request, url) {
  const { pathname, searchParams } = url;
  if (/^\/(?:assets\/|@|src\/|node_modules\/|__vite_hmr_website$)/.test(pathname)) return true;
  if (!['GET', 'HEAD'].includes(request.method)) return false;
  // The on-device browser authorizes its fullscreen Console on this exact origin.
  // Sending this document to the website redirects it away from its native session.
  // A single-device employee's canonical viewer URL omits the default deviceId.
  if (pathname === '/chats' && searchParams.get('desktopFullscreen') === '1' &&
      searchParams.get('employeeId')) return false;
  if (pathname === '/oauth-callback-bridge.js' || pathname === '/__aglit_dev_flip') return true;
  if (pathname === '/oauth/callback') {
    const destination = request.headers['sec-fetch-dest'];
    const accept = request.headers.accept;
    if (destination && destination !== 'document' || accept && !accept.includes('text/html')) return false;
    const state = searchParams.get('state') || '';
    // Worker-owned native and desktop returns keep their original callbacks.
    return !state.startsWith('aglit-native.') && !state.includes('::desktop-oauth::') &&
      (state.length > 0 || !/(?:^|;\s*)aglit_native_google=/.test(request.headers.cookie || ''));
  }
  const destination = request.headers['sec-fetch-dest'];
  const accept = request.headers.accept || '';
  const nativeClient = request.headers['x-aglit-mobile-client'] === '1' ||
    searchParams.get('client') === 'mobile' || /Aglit-Mobile/i.test(String(request.headers['user-agent'] || ''));
  if (!nativeClient && !request.headers.upgrade && !pathname.startsWith('/remote-access') &&
      (!destination || ['document', 'iframe'].includes(destination)) &&
      (!accept || /text\/html|application\/xhtml\+xml|\*\/\*/i.test(accept)) &&
      (['document', 'iframe'].includes(destination) || /text\/html|application\/xhtml\+xml/i.test(accept) ||
       matchRemoteBrowserRoute(pathname) || accountConsolePage.test(pathname) || pathname === '/login')) return true;
  return (
    (pathname === '/' || pathname === '/index.html') && !searchParams.has('settings') ||
    /^\/(?:download|security|privacy|terms|docs|blog(?:\/[^.]*)?|mobile\/open|subscription-success|subscription-cancelled)\/?$/.test(pathname) ||
    /^\/(?:favicon\.(?:ico|png)|logo(?:-icon(?:-white)?)?\.png|aglit-(?:splash-screen\.mp4|web-push-sw\.js)|robots\.txt|llms\.txt|sitemap\.xml)$/.test(pathname)
  );
}

function start(filename) {
  const config = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const stagingOnly = config.version === 4;
  const fields = stagingOnly ? ['tlsPort', 'version'] : 'apiPort,appPort,certFile,desktopPort,keyFile,metroPort,rendererPort,tlsPort,version,webPort'.split(',');
  if (config.version === 3) fields.push('devCertFile', 'devKeyFile');
  const consoleTls = stagingOnly || config.version === 3 && ['consoleCertFile','consoleKeyFile'].some(key => Object.hasOwn(config,key));
  if (consoleTls) fields.push('consoleCertFile','consoleKeyFile');
  const staging = stagingOnly || config.version === 3 && ['stagingCertFile', 'stagingKeyFile', 'stagingPort'].some(key => Object.hasOwn(config, key));
  if (staging) fields.push('stagingCertFile', 'stagingKeyFile', 'stagingPort');
  if (![2, 3, 4].includes(config.version) || Object.keys(config).sort().join(',') !== fields.sort().join(',')) throw Error('Closed private gateway configuration required');
  const ports = stagingOnly ? ['tlsPort', 'stagingPort'] : ['apiPort', 'appPort', 'desktopPort', 'webPort', 'metroPort', 'rendererPort', 'tlsPort', ...(staging ? ['stagingPort'] : [])];
  for (const key of ports) if (!Number.isInteger(config[key]) || config[key] < 1024 || config[key] > 65535) throw Error('Private development ports required');
  if (new Set(ports.map(key => config[key])).size !== ports.length) throw Error('Distinct development listeners required');
  const root = path.join(os.homedir(), '.aglit-ai/development/private-dev-access');
  for (const key of [...(stagingOnly ? [] : ['certFile', 'keyFile']), ...(config.version === 3 ? ['devCertFile', 'devKeyFile'] : []), ...(staging ? ['stagingCertFile', 'stagingKeyFile'] : []), ...(consoleTls ? ['consoleCertFile','consoleKeyFile'] : [])]) {
    const value = config[key], stat = fs.lstatSync(value);
    if (!path.isAbsolute(value) || !value.startsWith(root + path.sep) || fs.realpathSync(value) !== value || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077) throw Error('Private development TLS material required');
  }
  const cert = fs.readFileSync(stagingOnly ? config.stagingCertFile : config.certFile), key = fs.readFileSync(stagingOnly ? config.stagingKeyFile : config.keyFile);
  const leaf = new X509Certificate(cert);
  if (!stagingOnly && (!leaf.checkHost('aglit.app') || !leaf.checkHost('metro.aglit.app') || Date.parse(leaf.validFrom) > Date.now() || Date.parse(leaf.validTo) <= Date.now())) throw Error('Valid aglit.app certificate required');
  let devContext, devLeaf;
  if (config.version === 3) {
    const devCert = fs.readFileSync(config.devCertFile), devKey = fs.readFileSync(config.devKeyFile);
    devLeaf = new X509Certificate(devCert);
    if (!devLeaf.checkHost('dev.aglit.ai') ||
        Date.parse(devLeaf.validFrom) > Date.now() || Date.parse(devLeaf.validTo) <= Date.now()) throw Error('Valid dev.aglit.ai certificate required');
    devContext = tls.createSecureContext({cert: devCert, key: devKey, minVersion: 'TLSv1.2'});
  }
  let stagingContext, stagingLeaf;
  if (staging) {
    const stagingCert = fs.readFileSync(config.stagingCertFile), stagingKey = fs.readFileSync(config.stagingKeyFile);
    stagingLeaf = new X509Certificate(stagingCert);
    if (!stagingLeaf.checkHost('staging.aglit.ai') ||
        Date.parse(stagingLeaf.validFrom) > Date.now() || Date.parse(stagingLeaf.validTo) <= Date.now()) throw Error('Valid staging.aglit.ai certificate required');
    stagingContext = tls.createSecureContext({cert: stagingCert, key: stagingKey, minVersion: 'TLSv1.2'});
  }
  let consoleContext, consoleLeaf;
  if (consoleTls) {
    const consoleCert=fs.readFileSync(config.consoleCertFile),consoleKey=fs.readFileSync(config.consoleKeyFile);
    consoleLeaf=new X509Certificate(consoleCert);
    if (!consoleLeaf.checkHost('console.dev.aglit.ai') || !consoleLeaf.checkHost('console.staging.aglit.ai') ||
        Date.parse(consoleLeaf.validFrom)>Date.now() || Date.parse(consoleLeaf.validTo)<=Date.now()) throw Error('Valid Console environment certificate required');
    consoleContext=tls.createSecureContext({cert:consoleCert,key:consoleKey,minVersion:'TLSv1.2'});
  }
  // The game is optional and exists only on the original private Dev gateway.
  const worldCert = config.version===3 && consoleTls ? require('./renew-console-certificate.cjs') : null;
  const world = worldCert?.worldAvailable() ? require('./world-dev-route.cjs') : null;
  let worldIngress;
  const isConsoleTlsHost = host => ['console.dev.aglit.ai','console.staging.aglit.ai'].includes(host);
  const coversDev = host => Boolean(devLeaf?.checkHost(host) || isConsoleTlsHost(host) && consoleLeaf?.checkHost(host));
  const coversStaging = host => Boolean(stagingLeaf?.checkHost(host) || isConsoleTlsHost(host) && consoleLeaf?.checkHost(host));
  const isStagingHost = host => /^(?:[a-z0-9-]+\.)?staging\.aglit\.ai$/.test(host);
  const isDevHost = host => /^(?:[a-z0-9-]+\.)?dev\.aglit\.ai$/.test(host);
  const isConsoleHost = host => ['dev.aglit.ai', 'console.dev.aglit.ai'].includes(host);
  const isMetroHost = host => ['metro.aglit.app', 'metro.dev.aglit.ai'].includes(host);
  function target(request, requestUrl = request.url) {
    const host = request.headers.host || request.headers[':authority'];
    if (typeof host === 'string' && host.replace(/:443$/, '') === 'console.aglit.app') return null;
    if (typeof host !== 'string' || !/^(?:(?:[a-z0-9-]+\.)?aglit\.app|(?:[a-z0-9-]+\.)?(?:dev|staging)\.aglit\.ai)(?::443)?$/.test(host) || isDevHost(host.replace(/:443$/, '')) && (!devContext || !coversDev(host.replace(/:443$/, '')))) return null;
    if (stagingOnly && !isStagingHost(host.replace(/:443$/, ''))) return null;
    let url;
    try {url = new URL(requestUrl, 'https://aglit.app');} catch {return null;}
    const pathname = url.pathname;
    if (pathname === '/__aglit-prod' || pathname.startsWith('/__aglit-prod/')) return null;
    const hostname = host.split(':')[0];
    // Metro already serves the admitted native Dev bundle. Its private TLS
    // origin can also recover the static mobile renderer when Dev's web URL fails.
    if (hostname === 'metro.aglit.app' && !request.headers.upgrade && ['GET', 'HEAD'].includes(request.method)) {
      if (pathname === '/setup/local-employee' && url.searchParams.get('client') === 'mobile') {
        return {host: '127.0.0.1', port: config.apiPort, path: pathname + '?client=mobile', mobileRenderer: true};
      }
      if (pathname.startsWith('/remote-access/assets/')) {
        return {host: '127.0.0.1', port: config.rendererPort, path: pathname, mobileRenderer: true};
      }
    }
    if (isConsoleHost(hostname) && /^\/setup\/local-employee\/?$/.test(pathname) &&
        ['GET', 'HEAD'].includes(request.method) && !request.headers.upgrade &&
        (url.searchParams.get('client') === 'mobile' || request.headers['x-aglit-mobile-client'] === '1')) {
      return {host: '127.0.0.1', port: config.apiPort, path: '/setup/local-employee' + url.search};
    }
    if (hostname === 'dev.aglit.ai' && routesToDevWebsite(request, url)) {
      return {host: '127.0.0.1', port: config.webPort};
    }
    if (isStagingHost(hostname)) {
      if (!stagingContext || !coversStaging(hostname) || /^\/(?:__vite|@|src\/|node_modules\/|hot(?:\/|$)|status$)/.test(pathname) || pathname.includes('__vite_hmr')) return null;
      return {host: '127.0.0.1', port: config.stagingPort};
    }
    // Renderer document aliases use the Worker's authenticated shell.
    if (isConsoleHost(hostname) && ['/remote-access/', '/remote-access/index.html'].includes(pathname) &&
        ['GET', 'HEAD'].includes(request.method) && !request.headers.upgrade) {
      return {host: '127.0.0.1', port: config.apiPort, path: '/remote-access' + url.search};
    }
    if (isConsoleHost(hostname) && (pathname.startsWith('/remote-access/assets/') ||
        pathname === '/remote-access/__aglit_renderer_changes')) return {host: '127.0.0.1', port: config.rendererPort};
    if (isConsoleHost(hostname) && pathname.startsWith('/remote-access/') &&
        !/^\/remote-access\/(?:api|user\/api|public\/api)(?:\/|$)/.test(pathname)) {
      return {host: '127.0.0.1', port: config.desktopPort};
    }
    if (isConsoleHost(hostname) && ['/__vite_hmr_desktop', '/remote-access/__vite_hmr_desktop'].includes(pathname)) return {host: '127.0.0.1', port: config.desktopPort};
    // Console routes keep their original Worker and native sign-in listener.
    if (isConsoleHost(hostname)) {
      const signInDocument = pathname === '/' && url.searchParams.get('login') === '1';
      const signInAsset = /^\/(?:assets\/|bundledDevClient\.mjs$|@|src\/|node_modules\/|__vite_hmr_app$|__aglit_dev_startup_error$)/.test(pathname);
      if (!signInDocument && !signInAsset) return {host: '127.0.0.1', port: config.apiPort};
    }
    return {host: '127.0.0.1', port: isMetroHost(hostname) ? config.metroPort : ['aglit.app', 'www.aglit.app', 'www.dev.aglit.ai'].includes(hostname) ? config.webPort : config.appPort};
  }
  const stagingActive = {finite: 0, assets: 0, events: 0, health: 0, upgrades: 0};
  const stagingAssetQueue = new Set();
  function admitStaging(kind) {
    if (stagingActive[kind] >= stagingProxyLimits[kind]) return null;
    stagingActive[kind]++;
    return () => {
      stagingActive[kind]--;
      if (kind === 'assets') {
        stagingAssetQueue.values().next().value?.(admitStaging('assets'));
      }
    };
  }
  function queueStagingAsset(request, response, connect) {
    if (stagingAssetQueue.size >= stagingAssetQueueLimit) return false;
    const stream = response.stream;
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, stagingAssetWaitMs);
    timer.unref();
    function finish(release) {
      stagingAssetQueue.delete(finish);
      clearTimeout(timer);
      request.off('aborted', cancel);
      response.off('close', cancel);
      stream?.off('close', cancel);
      connect(release);
    }
    stagingAssetQueue.add(finish);
    request.once('aborted', cancel);
    response.once('close', cancel);
    stream?.once('close', cancel);
    return true;
  }
  // Multiplex module requests over HTTPS; WebSocket clients retain HTTP/1.1 upgrades.
  let diagnosticUntil = Date.now() + 10 * 60_000;
  let diagnosticRemaining = 100;
  let mobileTraceBudget = { minute: 0, count: 0 };
  let moduleErrorRemaining = 30;
  // Always-on, rate-limited log of module upstream failures and retries.
  const moduleUpstreamLog = {minute: 0, logged: 0, dropped: 0};
  let pendingRemaining = 20;
  const lastDevApiIssueByRoute = new Map();
  const requestBudget = {phone: 500, metro: 100, other: 150};
  const renewDiagnostics = () => {
    diagnosticUntil = Date.now() + 10 * 60_000;
    diagnosticRemaining = 100; moduleErrorRemaining = 30; pendingRemaining = 20;
    requestBudget.phone = 500; requestBudget.metro = 100; requestBudget.other = 150;
  };
  process.on('SIGUSR2', renewDiagnostics);
  const selectTlsContext = (name, callback) => {
    if(world && name===world.name){
      try { return callback(null,worldCert.worldContext()); } catch(e) { return callback(e); }
    }
    if (isConsoleTlsHost(name) && (!stagingOnly || isStagingHost(name)) && consoleLeaf?.checkHost(name)) return callback(null, consoleContext);
    if (isDevHost(name) && devLeaf?.checkHost(name)) return callback(null, devContext);
    return callback(null, isStagingHost(name) && stagingLeaf?.checkHost(name) ? stagingContext : undefined);
  };
  // The Dev splash and Console share these public images. Serve them from
  // the gateway checkout so cold mobile startup can render while Vite flips.
  const devBranding = new Map();
  if (!stagingOnly) {
    for (const filename of ['favicon.ico', 'favicon.png', 'logo-icon.png', 'logo-icon-white.png']) {
      const filepath = path.join(__dirname, '../../packages/web-app/public', filename);
      if (!fs.existsSync(filepath)) continue;
      const asset = fs.readFileSync(filepath);
      devBranding.set(filename, {
        asset,
        contentType: filename.endsWith('.ico') ? 'image/x-icon' : 'image/png',
        etag: '"' + createHash('sha256').update(asset).digest('hex') + '"',
      });
    }
  }
  // One cold Vite client can request hundreds of modules through the same SSH
  // transport. Bound source sockets across the three UI servers so the API
  // and TLS connections can continue to use the transport during startup.
  const devSourceAgent = new http.Agent({keepAlive: true, maxFreeSockets: 4, maxSockets: 18, maxTotalSockets: 24});
  const server = http2.createSecureServer({cert, key, ...(devContext || stagingOnly ? {SNICallback: selectTlsContext} : {}), minVersion: 'TLSv1.2', allowHTTP1: true, settings: {maxConcurrentStreams: 128}}, (request, response) => {
    if(world?.route(request,response,undefined,worldIngress))return;
    const forwardedHost = request.headers.host || request.headers[':authority'];
    const browserAlias = /^console\.(dev|staging)\.aglit\.ai(?::443)?$/.test(String(forwardedHost));
    let upstreamHost = browserAlias ? String(forwardedHost).replace(/^console\./, '') : forwardedHost;
    const forwardedHeaders = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !name.startsWith(':')));
    // These two TLS aliases address the same private backend. Canonicalize only
    // a browser Origin matching its exact requested alias; never other origins.
    if (browserAlias && forwardedHeaders.origin === 'https://'+forwardedHost)
      forwardedHeaders.origin='https://'+upstreamHost;
    const requestedHost = String(forwardedHost).replace(/:443$/, '');
    const browserRoute = browserConsoleRoute(request, requestedHost);
    const destination = target(request, browserRoute?.upstreamPath);
    if (!destination) {response.writeHead(421).end(); return;}
    if (browserRoute?.redirect) {
      response.writeHead(302, {location: browserRoute.redirect, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer'}).end();
      return;
    }
    if (destination.mobileRenderer) {
      upstreamHost = 'dev.aglit.ai';
      for (const name of ['authorization', 'cookie', 'origin', 'referer']) delete forwardedHeaders[name];
    }
    if ((isConsoleHost(requestedHost) || requestedHost === 'metro.aglit.app') && ['GET', 'HEAD'].includes(request.method)) {
      const brandingPath = /^\/(remote-access\/)?(favicon\.(?:ico|png)|logo-icon(?:-white)?\.png)(?:\?|$)/.exec(request.url);
      const branding = devBranding.get(brandingPath?.[2]);
      if (branding) {
        const headers = {'Content-Type': branding.contentType, 'Cache-Control': 'public, no-cache', ETag: branding.etag};
        const validators = String(request.headers['if-none-match'] || '').split(',').map(value => value.trim());
        if (validators.includes(branding.etag) || validators.includes('*')) {
          response.writeHead(304, headers).end();
          return;
        }
        response.writeHead(200, {...headers, 'Content-Length': branding.asset.length});
        response.end(request.method === 'HEAD' ? undefined : branding.asset);
        return;
      }
      if (brandingPath && !brandingPath[1]) destination.port = config.webPort;
    }
    if (!browserRoute?.upstreamPath && !isStagingHost(String(upstreamHost).replace(/:443$/, '')) &&
        serveEnvironment(request, response)) return;
    if (!isStagingHost(String(forwardedHost).replace(/:443$/, '')) && new URL(request.url, 'https://aglit.app').pathname === '/__aglit_dev_startup_error') {
      if (request.method !== 'POST' || request.headers.origin !== `https://${forwardedHost}`) {response.writeHead(403).end(); return;}
      let body = '';
      request.on('data', chunk => {body += chunk; if (body.length > 4096) request.destroy();});
      request.on('end', () => {try {
        const detail = JSON.parse(body);
        if (detail?.kind === 'mobile-startup-trace') {
          if (requestedHost !== 'dev.aglit.ai' || !validMobileStartupTrace(detail)) {
            response.writeHead(400).end(); return;
          }
          const minute = Math.floor(Date.now() / 60_000);
          if (mobileTraceBudget.minute !== minute) mobileTraceBudget = {minute, count: 0};
          if (mobileTraceBudget.count + detail.events.length > 300) {
            response.writeHead(429).end(); return;
          }
          mobileTraceBudget.count += detail.events.length;
          const at = new Date().toISOString();
          for (const entry of detail.events) console.log(JSON.stringify({event: 'mobile-startup-trace',
            at, source: detail.source, launch: detail.launch, startedAt: detail.startedAt, ...entry}));
          response.writeHead(204).end(); return;
        }
        if (Object.keys(detail).sort().join(',') !== 'file,kind,message' ||
            !['boot','probe','error','rejection'].includes(detail.kind) ||
            typeof detail.message !== 'string' || typeof detail.file !== 'string') throw Error();
        if (Date.now() < diagnosticUntil && diagnosticRemaining-- > 0)
          console.error(JSON.stringify({event:'private-dev-startup',at:new Date().toISOString(),host:forwardedHost,
            client:/iphone/i.test(request.headers['user-agent'] || '')?'phone':'other',
            kind:detail.kind,message:detail.message.slice(0,2400),file:detail.file.slice(0,500)}));
        response.writeHead(204).end();
      } catch {response.writeHead(400).end();}});
      return;
    }
    const metro = isMetroHost(String(forwardedHost).replace(/:443$/, ''));
    const metroPath = metro ? new URL(request.url, 'https://metro.aglit.app').pathname : null;
    const metroBundle = metro && metroPath.endsWith('.bundle');
    const metroManifest = metro && metroPath === '/' && request.headers['expo-platform'] === 'ios';
    const nativeStartupDocument = destination.path?.startsWith('/setup/local-employee');
    const started = performance.now();
    let upstreamMs = null, sentBytes = 0, logged = false;
    let errorBody = '';
    let socketMs = null, connectedMs = null, reusedSocket = false, upstreamError;
    let retriedDevApiRead = false;
    const phone = /iphone|aglit-mobile/i.test(request.headers['user-agent'] || '');
    const client = phone ? 'phone' : metroBundle || metroManifest ? 'metro' : 'other';
    // Only retain the numeric native build, never the full User-Agent or headers.
    const nativeBuild = /\b(?:AglitAI|Aglit-Mobile-Dev)\/([0-9.]{1,40})(?:\s|$)/i.exec(request.headers['user-agent'] || '')?.[1];
    const pendingTimer = setTimeout(() => {
      if ((metroBundle || /^\/remote-access\/(?:@|src\/|node_modules\/)/.test(request.url.split('?')[0])) &&
          Date.now() < diagnosticUntil && pendingRemaining-- > 0)
        console.error(JSON.stringify({event:'private-dev-pending',at:new Date().toISOString(),
          client, path:request.url.split('?')[0], ms:Math.round(performance.now()-started),
          upstreamMs, headersSent:response.headersSent, sentBytes}));
    }, 15000);
    pendingTimer.unref();
    response.once('finish', () => clearTimeout(pendingTimer));
    response.once('close', () => clearTimeout(pendingTimer));
    if ((phone || metroManifest || nativeStartupDocument) && Date.now() < diagnosticUntil && requestBudget[client] > 0)
      console.log(JSON.stringify({event:'private-dev-request-start',at:new Date().toISOString(),host:forwardedHost,path:request.url.split('?')[0],client,nativeBuild}));
    for (const name of ['write', 'end']) {
      const original = response[name].bind(response);
      response[name] = (chunk, ...args) => {
        if (typeof chunk === 'string' || ArrayBuffer.isView(chunk)) {
          sentBytes += Buffer.byteLength(chunk, typeof args[0] === 'string' ? args[0] : undefined);
          // Keep the start of an uncompressed 5xx body: Dev API errors are short JSON codes.
          if (response.statusCode >= 400 && errorBody.length < 300 && !response.getHeader('content-encoding'))
            errorBody += Buffer.from(chunk).toString('utf8', 0, 300);
        }
        return original(chunk, ...args);
      };
    }
    const log = complete => {
      if (logged) return;
      logged = true;
      const ms = Math.round(performance.now() - started);
      if (!stagingRequest && destination.port === config.apiPort && !events &&
          !String(response.getHeader('content-type') || '').includes('event-stream') &&
          (retriedDevApiRead || upstreamError || response.statusCode >= 500 || ms >= 1000 || nativeStartupDocument && response.statusCode >= 400 ||
            [401, 402, 403].includes(response.statusCode))) {
        // Throttle per route and status class so a steady 401 can't hide a 503.
        const route = (nativeStartupDocument ? 'mobile_startup' : health ? 'health' : requestPath.startsWith('/remote-access/') ? 'remote_access' : 'other') +
          (response.statusCode >= 400 && response.statusCode < 500 ? '_' + response.statusCode : '');
        const now = performance.now();
        if (now - (lastDevApiIssueByRoute.get(route) ?? -Infinity) >= 10_000) {
          lastDevApiIssueByRoute.set(route, now);
          console.warn(JSON.stringify({event: 'private-dev-api-proxy-issue', at: new Date().toISOString(),
            gatewayPid: process.pid, route, client, complete, ms, socketMs, connectedMs, reusedSocket, upstreamMs,
            upstreamError, retriedDevApiRead: retriedDevApiRead || undefined,
            status: response.headersSent ? response.statusCode : null, sentBytes,
            // Which route and which error code: ids are masked, only a JSON `error` code is kept.
            method: request.method, path: requestPath.replace(/[0-9a-f]{8,}(?:-[0-9a-f]{4,})*/gi, ':id').slice(0, 120),
            error: (() => { try { return String(JSON.parse(errorBody).error ?? '').slice(0, 80) || undefined; } catch { return undefined; } })(),
            unavailable: response.getHeader('x-aglit-dev-unavailable') || undefined}));
        }
      }
      const moduleFailure = /^\/remote-access\/(?:@|src\/|node_modules\/)/.test(request.url.split('?')[0]) &&
        (response.statusCode >= 400 || !complete || String(response.getHeader('content-type') || '').includes('text/html'));
      if (Date.now() < diagnosticUntil && moduleFailure && moduleErrorRemaining-- > 0) {
        console.error(JSON.stringify({event: 'private-dev-module-failure', at: new Date().toISOString(),
          host: forwardedHost, path: request.url.split('?')[0], client, status: response.statusCode,
          complete, ms, upstreamMs, sentBytes, contentType: response.getHeader('content-type') || null}));
      }
      if (Date.now() > diagnosticUntil || requestBudget[client] <= 0 ||
          !(phone || metroBundle || metroManifest || nativeStartupDocument || response.statusCode >= 500 || ms > 1500 && /\.(?:js|mjs|css)$/.test(request.url.split('?')[0]))) return;
      requestBudget[client]--;
      console.log(JSON.stringify({event: 'private-dev-request', at: new Date().toISOString(), host: forwardedHost,
        path: request.url.split('?')[0], client, nativeBuild,
        status: response.statusCode, complete, ms, upstreamMs, sentBytes,
        stream: String(response.getHeader('content-type') || '').includes('event-stream')}));
    };
    response.once('finish', () => log(true));
    response.once('close', () => log(response.writableFinished));
    // React Native accepts a plain bundle too. Metro's multipart progress
    // envelope hides its cache validator and prevents native cache reuse.
    if (metroBundle) forwardedHeaders.accept = 'application/javascript';
    let upstream;
    const requestPath = request.url.split('?')[0];
    const stagingRequest = isStagingHost(requestedHost);
    const health = ['GET', 'HEAD'].includes(request.method) && requestPath === '/health';
    const rendererAsset = request.method === 'GET' && stagingRendererAsset.test(requestPath);
    const events = /(?:^|,)\s*text\/event-stream(?:\s*[;,]|$)/i.test(String(request.headers.accept || ''));
    const devApiRequest = isConsoleHost(requestedHost) && destination.port === config.apiPort;
    const replayableDevApiRead = devApiRequest && safeDevApiReads.has(requestPath) &&
      ['GET', 'HEAD'].includes(request.method) && !events &&
      !request.headers['transfer-encoding'] &&
      (request.headers['content-length'] === undefined || request.headers['content-length'] === '0');
    const devSourceRead = !stagingRequest && !events && ['GET', 'HEAD'].includes(request.method) &&
      [config.appPort, config.desktopPort, config.webPort].includes(destination.port);
    const stagingKind = health ? 'health' : rendererAsset ? 'assets' : events ? 'events' : 'finite';
    let release;
    // Vite module/asset GETs (Console under /remote-access, website at the root).
    const moduleRequest = /^(?:\/remote-access)?\/(?:@|src\/|node_modules\/|assets\/)/.test(requestPath);
    // The Dev Worker can close idle sockets before the gateway reuses them.
    // Handoffs and signaling writes need a fresh connection because an
    // unanswered POST may already have issued a ticket or advanced a peer.
    const browserHandoff = ['/api/users/me/web-handoff', '/auth/web-handoff/redeem',
      '/auth/session/sync', '/api/users/me/session-transfer', '/remote-access/api/auth',
      '/remote-access/api/auth/session'].includes(requestPath);
    const providerDiscovery = destination.port === config.apiPort && request.method === 'GET' &&
      (requestPath === '/auth/providers' || requestPath === '/auth/providers/');
    const signalingWrite = destination.port === config.apiPort && request.method === 'POST' &&
      requestPath.includes('/remote-desktop/webrtc/') && /\/(?:connect|sessions|offer|answer|ice)\/?$/.test(requestPath);
    const forward = (retry = 0) => {
    const freshConnection = stagingRequest || retry || browserHandoff || providerDiscovery || signalingWrite ||
      (devApiRequest && !replayableDevApiRead);
    const current = http.request({...destination, agent: devSourceRead ? devSourceAgent : freshConnection ? false : undefined, method: request.method, path: browserRoute?.upstreamPath || destination.path || request.url,
      headers: {...forwardedHeaders, host: upstreamHost, 'x-forwarded-proto': 'https', 'x-forwarded-host': upstreamHost}}, result => {
      upstreamMs = Math.round(performance.now() - started);
      // The web supervisor's flip 503 never reached a backend; retry it like a refused connection.
      if (moduleRequest && !stagingRequest && ['GET', 'HEAD'].includes(request.method) && result.statusCode === 503 &&
          result.headers['x-aglit-dev-unavailable'] && upstreamMs < 8_000) {
        result.resume();
        logModuleUpstream({outcome: 'retrying', attempts: retry + 1, status: 503, code: 'dev_unavailable_' + result.headers['x-aglit-dev-unavailable']});
        setTimeout(() => {
          if (!request.aborted && !response.destroyed && !response.headersSent) forward(retry + 1);
        }, Math.min(2_000, 250 * 2 ** retry));
        return;
      }
      if (retry) logModuleUpstream({outcome: 'recovered', attempts: retry + 1, status: result.statusCode});
      for (const name of ['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection']) delete result.headers[name];
      if (destination.mobileRenderer) {
        delete result.headers['set-cookie'];
        if (result.headers.location) {
          result.resume(); response.writeHead(502).end('Unexpected renderer redirect'); return;
        }
      }
      // WebKit does not consistently include WebSockets in CSP 'self'. Keep
      // private Vite HMR on this same validated origin without adding hosts.
      if (typeof result.headers['content-security-policy'] === 'string') {
        const websocketOrigin = `wss://${forwardedHost}`;
        result.headers['content-security-policy'] = result.headers['content-security-policy']
          .replace(/connect-src ([^;]*)/, (directive, sources) =>
            sources.split(/\s+/).includes(websocketOrigin) ? directive : `${directive} ${websocketOrigin}`);
      }
      if (metroBundle &&
          (result.statusCode === 304 || (result.statusCode === 200 && result.headers['last-modified']))) {
        // Metro validates its current graph with If-Modified-Since. Permit the
        // native URL cache to retain that code while revalidating on every load.
        result.headers['cache-control'] = 'private, no-cache';
      }
      const acceptsGzip = String(request.headers['accept-encoding'] || '').split(',').some(value => {
        const [name, ...parameters] = value.trim().split(';');
        const quality = parameters.find(value => value.trim().startsWith('q='));
        return name === 'gzip' && (!quality || Number(quality.trim().slice(2)) > 0);
      });
      // Workerd's HTTP loopback represents same-host origins with http. Reflect
      // the actual validated TLS origin only when the host is already admitted.
      const requestOrigin=request.headers.origin,allowedOrigin=result.headers['access-control-allow-origin'];
      if (typeof requestOrigin==='string' &&
          (requestOrigin==='https://'+upstreamHost || browserAlias && requestOrigin==='https://'+forwardedHost) &&
          (allowedOrigin==='http://'+upstreamHost || allowedOrigin==='https://'+upstreamHost))
        result.headers['access-control-allow-origin']=requestOrigin;
      const location = result.headers.location;
      if (location) {
        let redirect;
        try {redirect = new URL(location);} catch {}
        const loopbackRedirect = redirect && ['127.0.0.1', 'localhost'].includes(redirect.hostname) &&
          ports.filter(name => name !== 'tlsPort').some(name => String(config[name]) === redirect.port);
        // Local Worker redirects may inherit HTTP; the caller's private origin remains HTTPS.
        const samePrivateHostRedirect = redirect?.protocol === 'http:' && !redirect.port &&
          redirect.hostname === new URL(`https://${forwardedHost}`).hostname;
        if (redirect && (loopbackRedirect || samePrivateHostRedirect || browserAlias && redirect.origin === 'https://'+upstreamHost)) {
          redirect.protocol = 'https:'; redirect.host = forwardedHost; redirect.port = '';
          result.headers.location = redirect.toString();
        }
      }
      if (location && /^https?:\/\/(?:[a-z0-9-]+\.)?aglit\.ai(?:[/:]|$)/i.test(location) && !isDevHost(new URL(location).hostname) && !isStagingHost(new URL(location).hostname)) {
        result.resume(); response.writeHead(502).end('Development routing cannot redirect to production'); return;
      }
      let responseBody = result;
      // Optimized dependencies are already browser ESM with external .map files.
      // Vite appends those maps inline when serving @fs, tripling large contract
      // responses. Serve the same cached ESM; DevTools can fetch its map on demand.
      const dependencyRoot = path.join(os.homedir(), '.aglit-ai/development/private-dev-web/cache');
      const dependencyPrefix = '/remote-access/@fs' + dependencyRoot + '/';
      const dependencyPath = new URL(request.url, 'https://aglit.app').pathname;
      const dependency = dependencyPath.startsWith(dependencyPrefix) &&
        /^(app|website|desktop)\/deps\/[A-Za-z0-9_@.-]+\.js$/.test(dependencyPath.slice(dependencyPrefix.length));
      if (request.method === 'GET' && result.statusCode === 200 && dependency) {
        const filename = path.join(dependencyRoot, dependencyPath.slice(dependencyPrefix.length));
        if (fs.existsSync(filename) && fs.realpathSync(filename) === filename && fs.statSync(filename).isFile()) {
          result.resume();
          responseBody = fs.createReadStream(filename);
          delete result.headers['content-length']; delete result.headers['content-encoding'];
          result.headers['x-aglit-source-map'] = 'external';
          if (fs.existsSync(filename + '.map')) result.headers.sourcemap = path.basename(filename) + '.map';
        }
      }
      if (request.method === 'GET' && result.statusCode === 200 && moduleRequest &&
          /javascript/i.test(String(result.headers['content-type'] || '')) && !result.headers['content-encoding']) {
        const source = responseBody;
        const executable = stripInlineDevSourcemap();
        source.on('error', error => executable.destroy(error));
        response.once('close', () => executable.destroy());
        responseBody = source.pipe(executable);
        delete result.headers['content-length'];
        result.headers['x-aglit-source-map'] = dependency ? 'external' : 'local-vite';
      }
      const compressible = request.method !== 'HEAD' && result.statusCode === 200 &&
        !result.headers['content-encoding'] && /(?:text\/(?!event-stream)|javascript|json|svg)/i.test(String(result.headers['content-type'] || ''));
      result.headers.vary = result.headers.vary ? `${result.headers.vary}, Accept-Encoding` : 'Accept-Encoding';
      const sendBody = body => {
        if (stagingRequest) {
          pipeStagingResponse(body, response, () => {
            current.destroy();
            if (response.stream) response.stream.close(http2.constants.NGHTTP2_CANCEL);
            else response.destroy();
          });
        } else body.pipe(response);
      };
      if (compressible && acceptsGzip) {
        delete result.headers['content-length'];
        // A weak validator identifies unchanged content across encodings.
        if (result.headers.etag && !result.headers.etag.startsWith('W/')) result.headers.etag = `W/${result.headers.etag}`;
        result.headers['content-encoding'] = 'gzip';
        const gzip = createGzip();
        gzip.on('error', () => response.destroy());
        response.on('close', () => gzip.destroy());
        response.writeHead(result.statusCode, result.headers); sendBody(responseBody.pipe(gzip));
      } else {
        response.writeHead(result.statusCode, result.headers); sendBody(responseBody);
      }
      result.on('error', () => response.destroy());
      if (responseBody !== result) responseBody.on('error', () => response.destroy());
    });
    upstream = current;
    function logModuleUpstream(details) {
      if (!moduleRequest) return;
      const minute = Math.floor(Date.now() / 60_000);
      if (moduleUpstreamLog.minute !== minute) {
        if (moduleUpstreamLog.dropped) console.error(JSON.stringify({event: 'private-dev-module-upstream-dropped',
          at: new Date().toISOString(), count: moduleUpstreamLog.dropped}));
        Object.assign(moduleUpstreamLog, {minute, logged: 0, dropped: 0});
      }
      if (moduleUpstreamLog.logged++ >= 60) {moduleUpstreamLog.dropped++; return;}
      console.error(JSON.stringify({event: 'private-dev-module-upstream', at: new Date().toISOString(),
        host: forwardedHost, path: requestPath, upstreamPort: destination.port,
        ms: Math.round(performance.now() - started), load: os.loadavg()[0].toFixed(1), ...details}));
    }
    if (!stagingRequest && destination.port === config.apiPort) current.once('socket', socket => {
      socketMs = Math.round(performance.now() - started);
      reusedSocket = current.reusedSocket === true;
      if (socket.connecting) socket.once('connect', () => {connectedMs = Math.round(performance.now() - started);});
      else connectedMs = socketMs;
    });
    if (release) current.once('close', release);
    current.on('error', error => {
      if (request.aborted || response.destroyed) return;
      // A reused Dev API socket can close before the Worker acknowledges a
      // request. Retry one bodyless, allowlisted read on a new connection.
      if (retry === 0 && replayableDevApiRead && current.reusedSocket &&
          error.code === 'ECONNRESET' && !response.headersSent) {
        retriedDevApiRead = true;
        forward(retry + 1);
        return;
      }
      // Vite can drop or refuse connections while it restarts, swaps backends or
      // Agle is overloaded. An unanswered module GET/HEAD is safe to repeat, so
      // retry on a fresh connection for up to ~8s instead of a 503 that leaves
      // the page blank (browsers never retry failed module imports).
      const elapsed = Math.round(performance.now() - started);
      const retryable = !stagingRequest && moduleRequest && ['GET', 'HEAD'].includes(request.method) &&
        !response.headersSent && elapsed < 8_000;
      logModuleUpstream({outcome: retryable ? 'retrying' : 'failed', attempts: retry + 1, code: error.code || error.name,
        message: String(error.message || '').slice(0, 120), reusedSocket: current.reusedSocket === true});
      if (retryable) {
        setTimeout(() => {
          if (!request.aborted && !response.destroyed && !response.headersSent) forward(retry + 1);
        }, retry === 0 && current.reusedSocket ? 0 : Math.min(2_000, 250 * 2 ** retry));
        return;
      }
      upstreamError = error.code || error.name;
      if (Date.now() < diagnosticUntil && moduleErrorRemaining-- > 0) {
        console.error(JSON.stringify({event: 'private-dev-upstream-error', at: new Date().toISOString(),
          host: forwardedHost, path: request.url.split('?')[0], method: request.method,
          code: error.code || error.name, reusedSocket: current.reusedSocket === true,
          headersSent: response.headersSent, upstreamPort: destination.port}));
      }
      if (response.headersSent) {response.destroy(); return;}
      if (isStagingHost(String(upstreamHost).replace(/:443$/, ''))) {
        response.writeHead(503, {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '2'});
        response.end('Staging service unavailable. Retry shortly.');
        return;
      }
      const document = request.method === 'GET' &&
        (request.headers['sec-fetch-dest'] === 'document' || String(request.headers.accept || '').includes('text/html'));
      if (document) {
        response.writeHead(503, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '2'});
        response.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="2"><title>Aglit Dev is restarting</title><p>Development server is restarting. Retrying…</p>');
      } else response.writeHead(503).end('Development service unavailable');
    });
    if (retry) current.end(); else request.pipe(current);
    };
    function connect(slot) {
      if (request.aborted || response.destroyed) {
        slot?.();
        return;
      }
      if (stagingRequest && !slot) {
        request.resume();
        response.writeHead(503, {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '2'});
        response.end('Staging service busy. Retry shortly.');
        return;
      }
      release = slot;
      const cancelUpstream = () => {
        if (!response.writableFinished) upstream?.destroy();
      };
      request.once('aborted', cancelUpstream);
      response.once('close', cancelUpstream);
      if (stagingRequest) response.stream?.once('close', cancelUpstream);
      try {
        forward();
      } catch (error) {
        if (!stagingRequest) throw error;
        if (upstream) upstream.destroy();
        else release();
        if (!response.destroyed && !response.headersSent) {
          response.writeHead(502, {'cache-control': 'no-store'}).end('Staging service unavailable.');
        }
      }
    }
    const slot = stagingRequest ? admitStaging(stagingKind) : null;
    // Only immutable renderer GETs may wait. A tool request is admitted or rejected now.
    if (!stagingRequest || slot || stagingKind !== 'assets' ||
        !queueStagingAsset(request, response, connect)) {
      connect(slot);
    }
  });
  server.on('upgrade', (request, socket, head) => {
    if(world?.route(request,socket,head,worldIngress))return;
    const destination = target(request);
    if (!destination) {socket.destroy();return;}
    const host = request.headers.host;
    const browserAlias=/^console\.(dev|staging)\.aglit\.ai(?::443)?$/.test(String(host));
    const upstreamAuthority=browserAlias?host.replace(/^console\./,''):host;
    const pathname = request.url.split('?')[0];
    const stagingRequest = isStagingHost(String(host).replace(/:443$/, ''));
    const release = stagingRequest ? admitStaging('upgrades') : null;
    if (stagingRequest && !release) {
      socket.once('error', () => socket.destroy());
      socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 2\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const hmr = isMetroHost(host?.replace(/:443$/, '')) && pathname === '/hot' ||
      isConsoleHost(host?.replace(/:443$/, '')) && pathname.includes('__vite_hmr');
    const started = performance.now();
    const logSocket = stage => {
      if (hmr && Date.now() < diagnosticUntil && diagnosticRemaining-- > 0)
        console.log(JSON.stringify({event:'private-dev-hmr-socket',at:new Date().toISOString(),
          host,path:pathname,stage,ms:Math.round(performance.now()-started)}));
    };
    logSocket('upgrade');
    socket.once('close', () => logSocket('closed'));
    const upstream = net.connect({host: destination.host, port: destination.port}, () => {
      const headers = request.rawHeaders;
      const forwarded = Array.from({length: headers.length / 2}, (_, i) => [headers[i * 2], headers[i * 2 + 1]])
        .filter(([name]) => !['host', 'x-forwarded-proto', 'x-forwarded-host'].includes(name.toLowerCase()))
        .map(([name,value])=>[name,browserAlias&&name.toLowerCase()==='origin'&&value==='https://'+host?'https://'+upstreamAuthority:value]);
      forwarded.push(['Host',upstreamAuthority],['X-Forwarded-Proto', 'https'], ['X-Forwarded-Host',upstreamAuthority]);
      upstream.write(`${request.method} ${request.url} HTTP/${request.httpVersion}\r\n` + forwarded.map(([name, value]) => `${name}: ${value}`).join('\r\n') + '\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(socket); socket.pipe(upstream);
    });
    if (release) upstream.once('close', release);
    const close = () => {upstream.destroy();socket.destroy();};
    upstream.on('error', close); socket.on('error', close); socket.on('close', () => upstream.destroy());
  });
  server.headersTimeout = 15000;
  server.once('close', () => process.removeListener('SIGUSR2', renewDiagnostics));
  if(world)server.once('listening',()=>{worldIngress=world.ingress(server);});
  server.listen(config.tlsPort, '127.0.0.1', () => console.log('Private development TLS gateway ready'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => process.exit(0)));
  return server;
}
module.exports = {start, browserConsoleRoute, routesToDevWebsite};
if (require.main === module) start(path.resolve(process.argv[2]));
