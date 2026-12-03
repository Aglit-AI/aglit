#!/usr/bin/env node

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { createServer } = require('node:http');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..', '..');
const children = new Set();
let stopping = false;
let nativeHost,desktopWatcher,sourceTransport;

async function stopOwnedServices(code) {
  if (stopping) return;
  stopping = true;
  sourceTransport?.requestStop();
  // A failed compiler custody session must not skip the native Host's normal
  // shutdown and leave its original VM without a source launcher.
  try { await desktopWatcher?.close(); }
  catch { code=1;console.error('[dev] Desktop compiler closure failed; retaining its failure evidence.'); }
  try { await sourceTransport?.close(); }
  catch { code=1;console.error('[dev] Source transport closure remains unconfirmed.'); }
  for (const child of children) {
    if(child===nativeHost){if(child.connected)child.send({kind:'aglit-development-stop-v1'});continue;}
    if (child.exitCode === null && child.pid) spawnSync('taskkill.exe', ['/T', '/F', '/PID', String(child.pid)], {stdio:'ignore',windowsHide:true});
  }
  if(nativeHost&&nativeHost.exitCode===null){
    const closed=await new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),90000);nativeHost.once('exit',()=>{clearTimeout(timer);resolve(true)})});
    if(!closed){
      console.error('[dev] Native Host has not confirmed owned shutdown; preserving it for its native controls.');
      process.exitCode=1;
      // Native controls may finish later (for example after a cleanup dialog is
      // acknowledged). Services are already closed; retain the failed result
      // but do not leave this launcher holding the source session indefinitely.
      nativeHost.once('exit',()=>process.exit(1));
      if(nativeHost.exitCode!==null||nativeHost.signalCode!==null)process.exit(1);
      return;
    }
  }
  process.exit(code);
}

function canConnect(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let finished = false;
    const finish = value => {
      if (finished) return;
      finished = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(500);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

function parseListenerOutput(output) {
  const parsed = JSON.parse(String(output || '').trim() || '[]');
  const items = parsed == null ? [] : Array.isArray(parsed) ? parsed : [parsed];
  if (items.some(item => !item || !Number.isInteger(item.port) || !Number.isInteger(item.pid))) {
    throw new Error('Invalid listener inventory; refusing to infer ownership.');
  }
  return items;
}

function listeners() {
  const script = [
    '$ErrorActionPreference = "Stop";',
    '$processes = @{}; Get-CimInstance Win32_Process | ForEach-Object { $processes[[int]$_.ProcessId] = $_ };',
    '$items = @(Get-NetTCPConnection -State Listen | ForEach-Object {',
    '  $chain = @(); $owner = $processes[[int]$_.OwningProcess];',
    '  for ($depth = 0; $owner -and $depth -lt 12; $depth++) {',
    '    $chain += [pscustomobject]@{ pid = $owner.ProcessId; executable = $owner.ExecutablePath; commandLine = $owner.CommandLine };',
    '    $owner = $processes[[int]$owner.ParentProcessId];',
    '  }',
    '  [pscustomobject]@{ port = $_.LocalPort; pid = $_.OwningProcess; processes = @($chain) }',
    '}); $items | ConvertTo-Json -Depth 6 -Compress',
  ].join(' ');
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      encoding: 'utf8',
      windowsHide: true,
    }
  );
  if (result.status !== 0)
    throw new Error('Cannot inspect existing listeners; refusing to launch competing services.');
  return parseListenerOutput(result.stdout);
}

function commandArguments(commandLine) {
  const source = String(commandLine || '').trim();
  const pattern = /\s*(?:"([^"]*)"|([^\s"]+))(?=\s|$)/y;
  const args = [];
  while (pattern.lastIndex < source.length) {
    const match = pattern.exec(source);
    if (!match) return [];
    args.push(match[1] ?? match[2]);
  }
  return args;
}

function samePath(actual, expected) {
  const normalize = value =>
    String(value || '')
      .replace(/\\/g, '/')
      .toLowerCase();
  return normalize(actual) === normalize(expected);
}

function nodeArguments(owner) {
  if (!owner || !samePath(owner.executable, process.execPath)) return [];
  const args = commandArguments(owner.commandLine);
  if (!samePath(args.shift(), process.execPath)) return [];
  return args;
}

function isHostedSupervisor(owner) {
  const args = nodeArguments(owner);
  return (
    samePath(args[0], path.join(root, 'packages/public-api/infra/scripts/dev-local.js')) &&
    args.slice(1).every(argument => argument === '--local')
  );
}

function isExpectedListener(service, listener, inventory) {
  const chain = Array.isArray(listener.processes) ? listener.processes : [];
  const owner = chain[0];
  if (!owner || owner.pid !== listener.pid) return false;
  const args = nodeArguments(owner);
  if (service.name === 'Runtime API') {
    let entry = args;
    const tsxDirectory = path.dirname(require.resolve('tsx/cli'));
    if (samePath(args[0], require.resolve('tsx/cli'))) {
      entry = args.slice(1);
      if (
        entry[0] === '--tsconfig' &&
        (samePath(entry[1], 'api/tsconfig.json') ||
          samePath(entry[1], path.join(root, 'packages/desktop-app/api/tsconfig.json')))
      ) {
        entry = entry.slice(2);
      }
    } else if (
      args[0] === '--require' &&
      samePath(args[1], path.join(tsxDirectory, 'preflight.cjs')) &&
      args[2] === '--import' &&
      samePath(args[3], pathToFileURL(path.join(tsxDirectory, 'loader.mjs')).href)
    ) {
      entry = args.slice(4);
    } else {
      return false;
    }
    return (
      entry.length === 1 &&
      (samePath(entry[0], 'api/dev-server.ts') ||
        samePath(entry[0], path.join(root, 'packages/desktop-app/api/dev-server.ts'))) &&
      service.ports.every(portNumber =>
        inventory.some(item => item.port === portNumber && item.pid === listener.pid)
      )
    );
  }
  if (service.name === 'Shared Dev API') {
    return args.length === 2 &&
      samePath(args[0], path.join(root, 'scripts/dev/dev-windows-terminal.js')) &&
      args[1] === '--forward-shared-dev-api';
  }


  if (service.name === 'Shared renderer' || service.name === 'Hosted web') {
    const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
    if (!samePath(args[0], vite)) return false;
    const options = new Map();
    for (let index = 1; index < args.length; index++) {
      if (args[index] === '--strictPort') continue;
      if (
        !['--host', '--port', '--config'].includes(args[index]) ||
        options.has(args[index]) ||
        index + 1 >= args.length
      )
        return false;
      options.set(args[index], args[++index]);
    }
    const config = options.get('--config');
    return (
      options.get('--host') === '127.0.0.1' &&
      options.get('--port') === String(listener.port) &&
      (service.name === 'Hosted web'
        ? samePath(config, 'vite.config.app.ts') ||
          samePath(config, path.join(root, service.cwd, 'vite.config.app.ts'))
        : config === undefined || samePath(config, path.join(root, service.cwd, 'vite.config.ts')))
    );
  }
  if (service.name === 'Hosted API and local proxy') {
    const supervisor = chain.find(isHostedSupervisor);
    if (!supervisor || !inventory.some(item => item.port === 8788 && item.pid === supervisor.pid))
      return false;
    if (listener.port === 8788) return owner.pid === supervisor.pid;
    const workerPort =
      listener.port === 9229 ? 8787 : listener.port === 9230 ? 8789 : listener.port;
    const worker = path.join(root, 'node_modules/@cloudflare/workerd-windows-64/bin/workerd.exe');
    const workerArgs = commandArguments(owner.commandLine);
    return (
      samePath(owner.executable, worker) &&
      samePath(workerArgs[0], worker) &&
      workerArgs[1] === 'serve' &&
      workerArgs.includes(`--socket-addr=entry=127.0.0.1:${workerPort}`) &&
      inventory.some(item => item.port === workerPort && item.pid === listener.pid)
    );
  }
  return false;
}

async function responseAt(portNumber, pathname) {
  const response = await fetch(`http://127.0.0.1:${portNumber}${pathname}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
  if (response.status !== 200) throw new Error('Service is not ready.');
  return response;
}

async function isServiceReady(service) {
  try {
    if (!(await Promise.all(service.ports.map(canConnect))).every(Boolean)) return false;
    if (service.name === 'Runtime API') {
      const api = await (await responseAt(service.ports[0], '/health')).json();
      const remote = await (await responseAt(service.ports[1], '/health')).json();
      return (
        api.status === 'ok' &&
        api.mode === 'standalone' &&
        remote.status === 'ok' &&
        remote.runtime?.isPackaged === false
      );
    }
    if (service.name === 'Shared Dev API') {
      const api = await (await responseAt(service.ports[0], '/health')).json();
      return api.status === 'healthy' && api.environment === 'development';
    }
    if (service.name === 'Shared renderer' || service.name === 'Hosted web') {
      const html = await (await responseAt(service.ports[0], '/')).text();
      const client = await (await responseAt(service.ports[0], '/@vite/client')).text();
      const indexFile = service.name === 'Hosted web' ? 'app.html' : 'index.html';
      const title = fs
        .readFileSync(path.join(root, service.cwd, indexFile), 'utf8')
        .match(/<title>[^<]*<\/title>/)?.[0];
      // Vite substitutes %ENV% placeholders in the served title, so match them as wildcards.
      const titlePattern =
        title &&
        new RegExp(
          title
            .split(/%[A-Z0-9_]+%/)
            .map(part => part.replace(/[.*+?^{}()|[\]\\]/g, char => '\\' + char).replace(/\x24/g, '\\x24'))
            .join('[^<]*')
        );
      return Boolean(
        titlePattern &&
        titlePattern.test(html) &&
        html.includes('/src/main.tsx') &&
        html.includes('/@vite/client') &&
        client.includes('createHotContext')
      );
    }
    if (service.name === 'Hosted API and local proxy') {
      const api = await (await responseAt(8787, '/health')).json();
      const proxy = await (await responseAt(8789, '/health')).json();
      return (
        api.status === 'healthy' && proxy.status === 'ok' && proxy.service === 'subdomain-proxy'
      );
    }
    return false;
  } catch {
    return false;
  }
}

function port(name, fallback) {
  const value = Number(process.env[name] || fallback);
  if (
    !Number.isInteger(value) ||
    value < 1024 ||
    value > 65535 ||
    [49117, 49118, 49119].includes(value)
  ) {
    throw new Error(`Invalid or production-reserved development port: ${name}`);
  }
  process.env[name] = String(value);
  return value;
}

function isolateWindowsDevEnvironment(env, appData) {
  const packagedUserData = path.join(appData, 'Aglit AI');
  if (
    env.AGLIT_USER_DATA_PATH &&
    path.resolve(env.AGLIT_USER_DATA_PATH).toLowerCase() ===
      path.resolve(packagedUserData).toLowerCase()
  ) {
    env.AGLIT_USER_DATA_PATH = path.join(appData, 'Aglit AI (Dev)');
  }
  for (const name of [
    'AGLIT_DEPLOY_GENERATION_ID',
    'AGLIT_REMOTE_ACCESS_DEVICE_ID',
    'AGLIT_MANAGED_DEVICE_ID',
  ]) {
    delete env[name];
  }
  env.AGLIT_IS_PACKAGED = '0';
  env.AGLIT_MANAGED_DEVICE = '0';
  env.AGLIT_RUNTIME_MODE = 'development';
}

function forwardSharedDevApi() {
  const requireDesktop = createRequire(path.join(root, 'packages/desktop-app/package.json'));
  const { createProxyMiddleware } = requireDesktop('http-proxy-middleware');
  const proxy = createProxyMiddleware({
    target: 'https://dev.aglit.ai',
    changeOrigin: true,
  });
  const validRequest = request =>
    request.headers.host === '127.0.0.1:8787' &&
    /^\/(?![\/\\])/.test(request.url || '');
  const server = createServer((request, response) => {
    if (!validRequest(request)) {
      response.writeHead(400).end();
      return;
    }
    void proxy(request, response, () => response.writeHead(502).end());
  });
  server.on('upgrade', (request, socket, head) => {
    if (validRequest(request)) proxy.upgrade(request, socket, head);
    else socket.destroy();
  });
  server.once('error', error => { throw error; });
  server.listen(8787, '127.0.0.1');
}


async function main() {
  if (process.platform !== 'win32') throw new Error('This launcher is for Windows.');
  if (process.argv.length === 3 && process.argv[2] === '--forward-shared-dev-api') {
    return forwardSharedDevApi();
  }
  const loaded = {};
  for (const name of ['.env.development', '.env.development.windows']) {
    const file = path.join(root, name);
    if (fs.existsSync(file)) Object.assign(loaded, require('dotenv').parse(fs.readFileSync(file)));
  }
  for (const [key, value] of Object.entries(loaded)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  const profileId = process.env.AGLIT_WINDOWS_STORE_DEVELOPMENT_PROFILE_ID;
  if (profileId !== undefined && !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(profileId))
    throw new Error('A Windows development profile UUID is required');
  const appData = process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming');
  isolateWindowsDevEnvironment(process.env, appData);
  // Local isolated KV may start without credential files; authorization still
  // requires its normal seeded account and provider configuration.
  // Source Console uses the same unprivileged loopback composition on both platforms.
  process.env.AGLIT_SOURCE_HOST_UI='1';
  process.env.AGLIT_LOCAL_APP_HOSTNAME='localhost';
  process.env.AGLIT_LOCAL_APP_PUBLIC_PROTOCOL='http';
  process.env.AGLIT_LOCAL_APP_PUBLIC_ORIGIN='http://localhost:8788';

  const apiPort = port('AGLIT_LOCAL_DESKTOP_RUNTIME_PORT', loaded.SERVER_PORT || 55217);
  const remotePort = port(
    'AGLIT_LOCAL_REMOTE_ACCESS_PORT',
    loaded.REMOTE_ACCESS_SERVER_PORT || 55218
  );
  process.env.SERVER_PORT = String(apiPort);
  process.env.PORT = String(apiPort);
  process.env.REMOTE_ACCESS_SERVER_PORT = String(remotePort);
  const rendererPort = port('VITE_DESKTOP_APP_PORT', 5174);
  const webPort = port('AGLIT_LOCAL_APP_VITE_PORT', 6173);
  process.env.AGLIT_LOCAL_DESKTOP_RUNTIME_PORT = String(apiPort);
  process.env.AGLIT_LOCAL_REMOTE_ACCESS_PORT = String(remotePort);
  process.env.AGLIT_LOCAL_DESKTOP_VITE_PORT = String(rendererPort);
  process.env.NODE_ENV = 'development';
  process.env.AGLIT_API_MODE = 'hmr';
  process.env.AGLIT_SKIP_GCP_SETUP = '1';
  process.env.AGLIT_SKIP_GCP_CHECK = '1';
  process.env.NX_DAEMON = 'false';
  const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
  const services = [
    {
      name: 'Shared renderer',
      ports: [rendererPort],
      cwd: 'packages/desktop-app',
      args: [vite, '--host', '127.0.0.1', '--port', String(rendererPort), '--strictPort'],
    },
    {
      enabled: process.env.AGLIT_DEV_WITH_WEB !== '0',
      name: 'Hosted web',
      ports: [webPort],
      cwd: 'packages/web-app',
      args: [
        vite,
        '--config',
        'vite.config.app.ts',
        '--host',
        '127.0.0.1',
        '--port',
        String(webPort),
        '--strictPort',
      ],
    },
    {
      enabled: process.env.AGLIT_DEV_WITH_PUBLIC_API === '0',
      name: 'Shared Dev API',
      ports: [8787],
      cwd: '.',
      args: [path.join(root, 'scripts/dev/dev-windows-terminal.js'), '--forward-shared-dev-api'],
    },
    {
      // The local Hosted API needs a Rivet engine with no Windows npm build.
      enabled: process.env.AGLIT_DEV_WITH_PUBLIC_API !== '0',
      name: 'Hosted API and local proxy',
      ports: [8787, 8788, 8789],
      reservedPorts: [9229, 9230],
      cwd: 'packages/public-api',
      args: [path.join(root, 'packages/public-api/infra/scripts/dev-local.js'), '--local'],
    },
  ];
  for (const service of services.filter(service => service.enabled === false))
    console.log(`[dev] Skipping ${service.name} (disabled by the selected preset).`);
  services.splice(0, services.length, ...services.filter(service => service.enabled !== false));
  const existing = listeners();
  for (const service of services) {
    const occupied = existing.filter(listener =>
      [...service.ports, ...(service.reservedPorts || [])].includes(listener.port)
    );
    if (!occupied.length) continue;
    const expectedOwners = occupied.every(listener =>
      isExpectedListener(service, listener, existing)
    );
    if (!expectedOwners || !(await isServiceReady(service))) {
      throw new Error(
        `${service.name} has an unexpected service owner or failed application readiness; preserve its owner and retry when ready.`
      );
    }
    service.reuse = true;
  }
  process.once('SIGINT', () => stopOwnedServices(130));
  process.once('SIGTERM', () => stopOwnedServices(143));
  process.on('message', message => {
    if (message && Object.keys(message).join(',') === 'kind' && message.kind === 'aglit-development-stop-v1')
      void stopOwnedServices(143);
  });
  for (const service of services) {
    if (service.reuse) {
      console.log(`[dev] Reusing ${service.name}; it will not be stopped by this launcher.`);
      continue;
    }
    console.log(`[dev] Starting ${service.name}.`);
    const child = spawn(process.execPath, service.args, {
      cwd: path.join(root, service.cwd),
      env: process.env,
      stdio: 'inherit',
      windowsHide: true,
    });
    children.add(child);
    child.once('error', error => {
      console.error(`[dev] ${service.name}: ${error.message}`);
      stopOwnedServices(1);
    });
    child.once('exit', code => {
      children.delete(child);
      if (!stopping) {
        console.error(`[dev] ${service.name} exited (${code}); stopping only owned services.`);
        stopOwnedServices(1);
      }
    });
    const deadline = Date.now() + 120000;
    while (!(await isServiceReady(service))) {
      if (Date.now() >= deadline)
        throw new Error(`${service.name} did not become ready within 120 seconds.`);
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  const sourceId=require('node:crypto').randomUUID(),proofs=new Map();let admittedPid;
  sourceTransport=await require('../../packages/desktop-app/controller-dev/host-source-transport.cjs').createHostSourceTransport({hostSource:false,id:sourceId,onStarted:async()=>{},onRestartRequested:async()=>{throw Error('Windows controller restart requires its native owner')},validateHostPid:async pid=>{
   if(pid!==admittedPid||!nativeHost?.connected)throw Error('Original native Dev Host required');const id=require('node:crypto').randomUUID();await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{proofs.delete(id);reject(Error('Native Host proof timed out'))},20000);proofs.set(id,{resolve:()=>{clearTimeout(timer);resolve()},reject:()=>{clearTimeout(timer);reject(Error('Original native Host changed'))}});nativeHost.send({kind:'aglit-source-pid-check-v1',id,pid})});
  }});
  console.log('[dev] Starting the native registered Host; it owns the original mini computer.');
  const host=spawn(process.execPath,[path.join(root,'packages/desktop-app/controller-dev/dev.cjs'),'--shared-desktop-development',...(profileId?['--aglit-mini-computer='+profileId]:[]),'--aglit-host-source='+sourceId,'--aglit-host-source-transport='+sourceTransport.port+':'+sourceTransport.publicKey],{cwd:root,env:process.env,stdio:['inherit','inherit','inherit','ipc'],windowsHide:false});
  nativeHost=host;children.add(host);host.on('message',message=>{if(message?.kind==='aglit-source-pid-proof-v1'&&Object.keys(message).sort().join(',')==='id,kind,valid'&&typeof message.valid==='boolean'){const pending=proofs.get(message.id);if(pending){proofs.delete(message.id);if(message.valid)pending.resolve();else pending.reject()}}});
  host.once('exit',code=>{children.delete(host);if(!stopping)void stopOwnedServices(code===0?0:1)});
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Native Host setup did not become ready within ten minutes')),600000);const done=error=>{clearTimeout(timer);host.removeListener('message',message);host.removeListener('error',done);host.removeListener('exit',exit);if(error)reject(error);else resolve()};const message=value=>{if(value&&Object.keys(value).sort().join(',')==='kind,pid'&&value.kind==='aglit-native-development-host-ready-v1'&&Number.isSafeInteger(value.pid)&&value.pid>0){admittedPid=value.pid;done()}};const exit=()=>done(Error('Native Host exited before its setup was ready'));host.on('message',message);host.once('error',done);host.once('exit',exit)});
  desktopWatcher=require('../../packages/desktop-app/scripts/dev-electron-watcher.js').runDevElectronWatcher({...process.env},{guestAdapter:require('../../packages/desktop-app/scripts/customer-development-guest-adapter.cjs').createCustomerDevelopmentGuestAdapter({sourceTransport})});
  if (services.some(service => service.name === 'Hosted API and local proxy'))
    console.log(
      '[dev] Hosted stack listening at http://localhost:8788/ — sign in using the configured Google account.'
    );
  else console.log('[dev] Desktop Dev is running with the shared Dev API.');
}

module.exports = {
  parseListenerOutput,
  listeners,
  isExpectedListener,
  isServiceReady,
  isolateWindowsDevEnvironment,
};

if (require.main === module) {
  main().catch(error => {
    console.error(`[dev] ${error.message}`);
    stopOwnedServices(1);
  });
}
