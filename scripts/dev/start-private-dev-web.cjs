#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {listenLazyVite} = require('./lazy-vite-listener.cjs');

// Prebundle only the linked CommonJS contracts that need ESM interop. Everything
// else, including @aglit-ai/types, is served from source so edits hot-update.
function desktopContractPrebundle(root, reload) {
  const optimizedWorkspaceSources = {
    '@aglit-ai/runtime-api/provider/account-model': ['runtime-api/provider/account-model.cjs'],
    '@aglit-ai/runtime-api/provider/codex-voice-names': ['runtime-api/provider/codex-voice-names.cjs'],
    '@aglit-ai/runtime-api/provider/conversation-history': ['runtime-api/provider/conversation-history.cjs'],
    '@aglit-ai/runtime-api/provider/employee-profiles': ['runtime-api/provider/employee-profiles.cjs'],
    '@aglit-ai/runtime-api/provider/teams': ['runtime-api/provider/teams.cjs'],
    '@aglit-ai/host-setup-shared/desktop-oauth-callback': ['host-setup-shared/src/contracts/desktop-oauth-callback.cjs'],
    '@aglit-ai/host-setup-shared/customer-host-store': [
      'host-setup-shared/src/contracts/customer-host-store.cjs',
      'host-setup-shared/src/contracts/customer-host-stores.json',
    ],
  };
  const linkedFiles = new Set([
    'runtime-api/package.json', 'host-setup-shared/package.json',
    ...Object.values(optimizedWorkspaceSources).flat(),
  ].map(file => path.join(root, 'packages', file)));
  const linkedFingerprint = () => {
    const hash = createHash('sha256');
    for (const file of linkedFiles) {
      hash.update(path.relative(root, file)).update('\0').update(fs.readFileSync(file)).update('\0');
    }
    return hash.digest('hex');
  };
  return {
    name: 'private-desktop-contract-prebundle',
    config(config) {
      const deps = config.optimizeDeps ||= {};
      // Key Vite's dependency cache on the linked CommonJS inputs.
      const transform = (deps.rolldownOptions ||= {}).transform ||= {};
      (transform.define ||= {}).__AGLIT_PRIVATE_LINKED_DEPS_SHA256__ = JSON.stringify(linkedFingerprint());
      if ((deps.include || []).some(name => name.startsWith('@aglit-ai/') &&
          !Object.hasOwn(optimizedWorkspaceSources, name))) deps.force = true;
    },
    configureServer(server) {
      // Prebundled files are outside Vite's HMR graph, so a change to one of these
      // few linked files still needs a new graph. Nothing else triggers one.
      let current = linkedFingerprint();
      let timer;
      const changed = (event, file) => {
        if (!['add', 'change', 'unlink'].includes(event) || !linkedFiles.has(path.resolve(file))) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          const next = linkedFingerprint();
          if (next === current) return;
          current = next;
          console.info('Linked CommonJS contract changed; reloading desktop graph:', path.relative(root, file));
          void Promise.resolve(reload()).catch(error => server.config.logger.error(error.message));
        }, 300);
      };
      server.watcher.add([...linkedFiles]);
      server.watcher.on('all', changed);
      server.httpServer?.once('close', () => {
        clearTimeout(timer);
        server.watcher.off('all', changed);
      });
    },
  };
}

// ports: public loopback ports, or 0 for a blue-green backend behind the
// supervisor. requestRecycle replaces the process-exit recycle in that mode.
async function start({ports = {app: 58888, website: 58889, desktop: 58884}, requestRecycle} = {}) {
  const root = path.resolve(__dirname, '../..');
  const origins = require('./private-dev-origins.cjs').privateDevOrigins();
  const account = require('./private-dev-account-config.cjs').loadPrivateDevAccountConfig({publicOnly: true, optional: true});
  const state = path.join(os.homedir(), '.aglit-ai/development/private-dev-web');
  fs.mkdirSync(state, {recursive: true, mode: 0o700});
  if (fs.realpathSync(state) !== state) throw Error('Canonical development web state required');
  for (const key of Object.keys(process.env)) if (key.startsWith('VITE_')) delete process.env[key];
  Object.assign(process.env, {
    NODE_ENV: 'development', PUBLIC_API_URL: 'http://127.0.0.1:58887',
    AGLIT_LOCAL_PUBLIC_API_ORIGIN: 'http://127.0.0.1:58887',
    AGLIT_PUBLIC_API_PROXY_TARGET: 'local',
    AGLIT_LOCAL_APP_HOSTNAME: origins.appHost, AGLIT_LOCAL_DEV_DOMAIN_ROOT: origins.domainRoot,
    AGLIT_LOCAL_APP_PUBLIC_ORIGIN: origins.appOrigin,
    AGLIT_LOCAL_DESKTOP_RUNTIME_ORIGIN: 'http://127.0.0.1:58817',
    AGLIT_LOCAL_APP_VITE_PORT: '58888', AGLIT_LOCAL_WEB_VITE_PORT: '58889',
    VITE_DESKTOP_APP_PORT: '58884', SERVER_PORT: '58817', AGLIT_DEV_SERVER_PORT: '58817',
    REMOTE_ACCESS_SERVER_PORT: '58818', AGLIT_DEV_WITH_PUBLIC_API: '1',
    AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN: 'http://127.0.0.1:58818',
    AGLIT_DEV_USE_PACKAGED_USER_DATA: '0',
    // Dev computers test the app; enabling a project's Pipelines here would build
    // what Staging already builds. Other environments show the suggestion.
    VITE_AGLIT_HIDE_PIPELINE_SUGGESTIONS: '1',
  });
  process.env.MIMALLOC_PURGE_DELAY ??= '0';
  const {createServer, loadConfigFromFile, mergeConfig} = await import('vite');
  const servers = [];
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    // Vite startup can be stuck inside a plugin or dependency optimizer.
    // Give active connections a graceful exit, then let launchd recover.
    const deadline = setTimeout(() => {
      console.error('Private development web did not shut down within 15 seconds');
      process.exit(1);
    }, 15_000);
    deadline.unref();
    try {
      await Promise.all(servers.map(server => server.close()));
      process.exit(0);
    } catch (error) {
      console.error('Private development web shutdown failed:', error.message);
      process.exit(1);
    } finally {
      clearTimeout(deadline);
    }
  };
  try {
    for (const [surface, filename, port, hostname] of [
      ['app', 'vite.config.app.private-dev.cts', ports.app, origins.appHost],
      ['website', 'vite.config.private-dev.cts', ports.website, origins.webHost],
      ['desktop', '../desktop-app/vite.config.ts', ports.desktop, origins.appHost],
    ]) {
      const listener = await listenLazyVite({port, onGenerationBudgetExceeded: generations => {
        // Closed Vite generations stay pinned by native plugin callbacks. A graceful
        // process recycle is the only release. Behind the supervisor a warm
        // replacement takes over first; standalone, launchd KeepAlive restarts it.
        if (requestRecycle) {requestRecycle(surface, generations); return;}
        console.error('Recycling private development web after', generations, 'Vite generations:', surface);
        void stop();
      }, onColdStartStalled: () => {
        console.error('Private development cold start stalled:', surface);
        void stop();
      }, create: async () => {
        const loaded = await loadConfigFromFile({command: 'serve', mode: 'development'}, path.join(root, 'packages/web-app', filename), undefined, 'warn', undefined, 'bundle');
        if (!loaded) throw Error('Existing web development configuration required');
        delete loaded.config.server?.proxy?.['/__aglit-prod'];
        // Public HTTPS and native loopback HTTP share this listener. Let Vite
        // derive the socket origin from its client URL for both entrypoints.
        if (loaded.config.server?.hmr && typeof loaded.config.server.hmr === 'object') {
          delete loaded.config.server.hmr.host;
          delete loaded.config.server.hmr.protocol;
          delete loaded.config.server.hmr.clientPort;
        }
        if (surface === 'desktop') delete loaded.config.server?.proxy?.['/remote-access/assets'];
        if (surface === 'desktop') {
          loaded.config.plugins.push(desktopContractPrebundle(root, () => listener.reload()));
        }
        for (const proxy of Object.values(loaded.config.server?.proxy || {})) {
          const target = typeof proxy === 'string' ? proxy : proxy.target;
          if (target && !['127.0.0.1', 'localhost', origins.appHost].includes(new URL(String(target)).hostname)) throw Error('Private web development cannot proxy to production');
        }
        const packageRoot = path.dirname(path.join(root, 'packages/web-app', filename));
        // Reload the graph only for real configuration. App source that a config
        // happens to import (SEO copy, generated routes, dev helpers) is still
        // served through Vite's module graph and hot-updates there; the config's own
        // copy refreshes on the next configuration reload or process start.
        const appSource = /[\\/]packages[\\/][^\\/]+[\\/]src[\\/]/;
        const configDependencies = new Set([path.resolve(packageRoot, filename), ...loaded.dependencies]
          .map(file => path.resolve(file)).filter(file => !appSource.test(file)));
        loaded.config.plugins.push({name: 'private-development-config-reload', configureServer(server) {
          let configReloadTimer;
          server.watcher.add([...configDependencies]);
          const changed = (event, file) => {
            if (!['add', 'change', 'unlink'].includes(event) || !configDependencies.has(path.resolve(file))) return;
            clearTimeout(configReloadTimer);
            configReloadTimer = setTimeout(() => {
              console.info('Reloading private development configuration:', surface, path.relative(root, file));
              void listener.reload().catch(error => server.config.logger.error(error.message));
            }, 150);
          };
          server.watcher.on('all', changed);
          server.httpServer?.once('close', () => {
            clearTimeout(configReloadTimer);
            server.watcher.off('all', changed);
          });
        }});
        loaded.config.plugins.push({name: 'private-development-module-errors', configureServer(server) {
          let remaining = 20;
          let startupReports = 30;
          server.middlewares.use((request, response, next) => {
            const pathname = request.url?.split('?')[0] || '';
            if (pathname === '/__aglit_dev_startup_error' && request.method === 'POST') {
              if (startupReports-- <= 0) {response.writeHead(429).end(); return;}
              let body = '';
              request.on('data', chunk => {body += chunk; if (body.length > 4096) request.destroy();});
              request.on('end', () => {
                try {
                  const detail = JSON.parse(body);
                  if (Object.keys(detail).sort().join(',') !== 'file,kind,message' ||
                      !['boot', 'error', 'rejection', 'probe'].includes(detail.kind) ||
                      typeof detail.message !== 'string' || typeof detail.file !== 'string') throw Error();
                  console.error(JSON.stringify({surface, event: 'startup', client: /iphone|aglit-mobile/i.test(request.headers['user-agent'] || '') ? 'phone' : 'other',
                    kind: detail.kind, message: detail.message.slice(0, 2400), file: detail.file.slice(0, 500)}));
                  response.writeHead(204).end();
                } catch {response.writeHead(400).end();}
              });
              return;
            }
            const slow = setTimeout(() => {if (remaining-- > 0) console.error(JSON.stringify({surface, pathname, status: 'pending'}));}, 15000);
            response.once('close', () => clearTimeout(slow));
            if (/^\/(?:remote-access\/(?:src|@|node_modules)|@|src\/|node_modules\/)/.test(pathname)) response.once('finish', () => {
              if (response.statusCode >= 400 && remaining-- > 0) console.error(JSON.stringify({surface, pathname, status: response.statusCode}));
            });
            next();
          });
      }});
      loaded.config.plugins.push({name: 'private-development-startup-errors', transformIndexHtml: {
        order: 'post', handler: () => [{tag: 'script', injectTo: 'head-prepend', children:
          `(()=>{let remaining=8;const clean=value=>String(value||'').replace(/https?:\\/\\/[^\\s"'<>]+/g,value=>{try{const u=new URL(value);return u.origin+u.pathname}catch{return '[URL]'}}).slice(0,2400);
          const report=(kind,message,file='')=>{if(remaining--<=0)return;fetch('/__aglit_dev_startup_error',{method:'POST',credentials:'omit',headers:{'content-type':'application/json'},body:JSON.stringify({kind,message:clean(message),file:clean(file)}),keepalive:true}).catch(()=>{});};
          window.__AGLIT_REPORT_STARTUP_ERROR__=(message,stack)=>report('error',message,stack);
          report('boot','HTML started');window.addEventListener('error',e=>report('error',e.message||'Module load failed',e.filename||(e.target&&e.target.src)),true);
          window.addEventListener('unhandledrejection',e=>report('rejection',e.reason&&e.reason.message||e.reason));
          const probe=()=>{const root=document.getElementById('root'),heading=root?.querySelector('h1'),box=heading?.getBoundingClientRect(),style=heading?getComputedStyle(heading):null;
          report('probe',JSON.stringify({root:root?.childElementCount||0,stage:window.__AGLIT_MAIN_STAGE__||'before-main',loading:root?.querySelector('[aria-label]')?.getAttribute('aria-label')?.slice(0,80),rootElements:Array.from(root?.children||[]).slice(0,4).map(e=>[e.tagName,e.className?.toString().slice(0,100)]),heading:!!heading,box:box&&{x:box.x,y:box.y,w:box.width,h:box.height},display:style?.display,visibility:style?.visibility,opacity:style?.opacity,color:style?.color,ancestors:(()=>{const a=[];for(let e=heading?.parentElement;e&&a.length<8;e=e.parentElement){const s=getComputedStyle(e);a.push([e.tagName,e.className?.toString().slice(0,60),s.opacity,s.visibility,s.contentVisibility,s.transform,s.filter]);}return a;})(),top:box&&document.elementFromPoint(box.x+10,box.y+10)?.outerHTML.slice(0,140),scrollY,viewport:[innerWidth,innerHeight],overlay:!!document.querySelector('vite-error-overlay')}));};
          const observer=new MutationObserver(()=>{if(document.getElementById('root')?.childElementCount){observer.disconnect();requestAnimationFrame(probe);}});observer.observe(document,{childList:true,subtree:true});
          setTimeout(probe,15000);setTimeout(()=>{observer.disconnect();probe();},45000);})();` }],
      }});
      // Agents edit this shared checkout all day, so every open Dev page gets a
      // hot update every few minutes. Each one loads new module copies the page
      // never frees, and tabs left open for days grew to several GB each until
      // the host ran out of memory. Hidden tabs did the opposite of idle: every
      // update, full reload and backend swap re-fetched and re-ran ~1,300 modules
      // in each background tab, pinning a Chrome core per tab. A hidden page now
      // holds all of them and refreshes once when it is shown again. A visible
      // page applies at most 30 hot updates, then waits for its next showing.
      loaded.config.plugins.push({name: 'private-development-hot-update-budget', transformIndexHtml: {
        order: 'post', handler: () => [{tag: 'script', injectTo: 'head-prepend', children:
          `(()=>{const Native=window.WebSocket,LIMIT=30;let applied=0,stale=false;const held=[];
          const hidden=()=>document.visibilityState==='hidden';
          document.addEventListener('visibilitychange',()=>{if(hidden())return;if(stale){(window.__aglitDevReload||(()=>location.reload()))();return;}held.splice(0).forEach(run=>run());});
          const isHmr=p=>p==='vite-hmr'||(Array.isArray(p)&&p.includes('vite-hmr'));
          function BudgetedSocket(url,protocols){const socket=protocols===undefined?new Native(url):new Native(url,protocols);
          if(!isHmr(protocols))return socket;const add=socket.addEventListener.bind(socket);
          const call=(listener,event)=>typeof listener==='function'?listener.call(socket,event):listener.handleEvent(event);
          socket.addEventListener=(type,listener,options)=>{
          if(type==='close')return add(type,event=>{if(hidden()){held.push(()=>call(listener,event));return;}return call(listener,event);},options);
          if(type!=='message')return add(type,listener,options);
          return add(type,event=>{let kind;try{kind=JSON.parse(event.data).type;}catch{}
          if(kind==='update'||kind==='full-reload'||kind==='prune'){if(hidden()){stale=true;return;}
          if(kind==='full-reload')return call(listener,event);if(stale||applied>=LIMIT){stale=true;return;}if(kind==='update')applied++;}
          return call(listener,event);},options);};return socket;}
          BudgetedSocket.prototype=Native.prototype;for(const k of ['CONNECTING','OPEN','CLOSING','CLOSED'])BudgetedSocket[k]=Native[k];
          window.WebSocket=BudgetedSocket;})();` }],
      }});
      const server = await createServer(mergeConfig(loaded.config, {
        ...(surface === 'desktop' ? {base: '/remote-access/'} : {}),
        configFile: false, envDir: false, root: packageRoot,
        cacheDir: path.join(state, 'cache', surface),
        resolve: {alias: [
          {find: /^@aglit-ai\/crypto\/(.+)$/, replacement: path.join(root, 'packages/crypto/src/$1')},
          {find: '@aglit-ai/crypto', replacement: path.join(root, 'packages/crypto/src/index.ts')},
        ]},
        optimizeDeps: {exclude: ['@aglit-ai/crypto'], include: ['@serenity-kit/opaque', '@noble/hashes/hmac', '@noble/hashes/sha256', '@noble/ciphers/aes', '@noble/curves/p256',
          // Linked CommonJS leaves need interop; keep React workspace source on HMR.
          ...(surface === 'desktop' ? [
            '@aglit-ai/runtime-api/provider/account-model', '@aglit-ai/runtime-api/provider/codex-voice-names',
          ] : []),
        ]},
        define: {
          __AGLIT_HOSTED_LOCAL_APP__: 'true',
          // JSON public configuration only; secrets never enter Vite defines.
          __AGLIT_PRIVATE_DEV_PUBLIC_CONFIG__: account ? JSON.stringify({appOrigin: 'https://dev.aglit.ai', apiBaseUrl: '/api', domainRoot: 'dev.aglit.ai',
            googleLoginClientId: account.GOOGLE_LOGIN_CLIENT_ID, googleToolsClientId: account.GOOGLE_CLIENT_ID,
            appleClientId: 'ai.aglit.signin'}) : 'undefined',
          'import.meta.env.VITE_DOMAIN_NAME': JSON.stringify(origins.domainRoot),
          'import.meta.env.VITE_APP_HOST': JSON.stringify(origins.appOrigin),
          'import.meta.env.VITE_PUBLIC_API_BASE_URL': JSON.stringify(surface === 'desktop' ? `${origins.appOrigin}/api` : '/api'),
          'import.meta.env.VITE_PUBLIC_CHAT_BASE_URL': JSON.stringify(origins.appOrigin),
        },
        server: {host: '127.0.0.1', allowedHosts: ['aglit.app', '.aglit.app', 'dev.aglit.ai', '.dev.aglit.ai'], port: 0, strictPort: false,
          // These listeners serve both retained and current Dev hostnames. Keep
          // CSS/font assets on the requesting origin instead of pinning them to
          // the legacy hostname (which violates font-src 'self' on dev.aglit.ai).
          origin: '',
          hmr: {path: `/__vite_hmr_${surface}`}},
      }));
      return server;
      }});
      servers.push(listener);
    }
  } catch (error) {await Promise.all(servers.map(server => server.close())); throw error;}
  console.log('Private development web available on demand on loopback ports', servers.map(server => server.port).join(', '));

  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
  return servers;
}
// Backend of the blue-green supervisor: Vite on ephemeral loopback ports,
// reporting them over IPC and asking for a warm replacement instead of exiting.
async function backend() {
  let asked = false;
  const servers = await start({ports: {app: 0, website: 0, desktop: 0}, requestRecycle: (surface, generations) => {
    if (asked) return;
    asked = true;
    console.error('Requesting warm private development web replacement after', generations, 'Vite generations:', surface);
    process.send({type: 'recycle'});
  }});
  const [app, website, desktop] = servers.map(server => server.port);
  // Let dev plugins broadcast their drain frame (aglit:dev-backend-draining) to
  // HMR clients before Vite closes its sockets; the supervisor already flipped.
  process.on('message', message => {
    if (message?.type === 'shutdown') setTimeout(() => process.kill(process.pid, 'SIGTERM'), 300);
  });
  process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
  process.send({type: 'ready', ports: {app, website, desktop}});
}

module.exports = {start, desktopContractPrebundle};
if (require.main === module) {
  const run = process.argv.includes('--backend') ? backend :
    process.env.AGLIT_DEV_WEB_SINGLE_PROCESS === '1' ? start :
      () => require('./private-dev-web-supervisor.cjs').supervise({script: __filename});
  // The IPC channel keeps a failed backend alive; exit so the supervisor retries.
  run().catch(error => {console.error(error.message); if (process.send) process.exit(1); process.exitCode = 1;});
}
