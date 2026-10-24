import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createCustomerLocalInference } from './customer-local-inference';
import { createCustomerGeminiInference } from './customer-gemini-inference';
import path from 'node:path';
import { app } from 'electron';

import { configureCustomerGuest, guestProgram, guestPrelude, guestEnd } from './customer-guest-configuration';
import { createCustomerNativeBrowserAuthority } from './customer-native-browser-authority';

/** Native-only enrolled SSH transport. No credential or identity claim is accepted from a renderer. */
export type CustomerGuestModelTransportDependencies = {
  sshArgs: readonly string[]; destination: string; enrollmentVMId: string;
  signal: AbortSignal; assertLive: () => Promise<void>;
  ownerId: string; ownerEmail?: string; localInstallationId?: string; employeeName: string; systemPrompt: string; selectedAccountId: string; model: string; codexCliPath: string;
  provider: 'codex' | 'grok' | 'gemini';
  /** Separate native-approved ChatGPT account when the model provider is not Codex. */
  browserSelectedAccountId?: string;
  assertOwner: () => Promise<unknown>; isManagedHost: () => boolean; fleetPublicKeys: readonly string[];
  accounts: { credential: (ownerId: string, accountId: string, provider: 'codex' | 'grok' | 'gemini') => Buffer;
    rotateCredential: (ownerId: string, accountId: string, credential: Buffer, provider: 'codex' | 'grok' | 'gemini') => void };
};

/** Starts only the separately approved browser authority; never invokes inference. */
export async function startCustomerGuestBrowserTransport(deps: Omit<CustomerGuestModelTransportDependencies, 'provider' | 'selectedAccountId' | 'model' | 'codexCliPath' | 'isManagedHost' | 'fleetPublicKeys'> & { browserSelectedAccountId: string }) {
  const result = await startTransport({ ...deps, provider: 'codex', selectedAccountId: deps.browserSelectedAccountId, model: '', codexCliPath: '', isManagedHost: () => false, fleetPublicKeys: [] }, true);
  return { close: result.close };
}

export async function startCustomerGuestModelTransport(deps: CustomerGuestModelTransportDependencies) {
  const result = await startTransport(deps, false);
  return { close: result.close, configuration: result.configuration as ReturnType<typeof configureCustomerGuest> };
}

async function startTransport(deps: CustomerGuestModelTransportDependencies, browserOnly: boolean) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(deps.enrollmentVMId) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(deps.destination))
    throw new Error('Customer model transport unavailable');
  const localBrowserScope = typeof deps.localInstallationId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(deps.localInstallationId);
  if (deps.browserSelectedAccountId && !localBrowserScope) throw new Error('Native local OS browser scope required');
  const browserAccountId = localBrowserScope ? deps.browserSelectedAccountId ?? (deps.provider === 'codex' ? deps.selectedAccountId : undefined) : undefined;
  await deps.assertLive(); await deps.assertOwner();
  const lifetime = new AbortController();
  const abort = () => lifetime.abort();
  deps.signal.addEventListener('abort', abort, { once: true });
  if (deps.signal.aborted) abort();
  const rpc = async (source: string, data: object, cleanup = false): Promise<string> => {
    if (!cleanup) { await deps.assertLive(); if (lifetime.signal.aborted) throw new Error('Transport revoked'); }
    return new Promise<string>((resolve, reject) => {
      const child = spawn('/usr/bin/ssh', [...deps.sshArgs, deps.destination, guestProgram(source)], {
        stdio: ['pipe', 'pipe', 'ignore'], ...(cleanup ? {} : { signal: lifetime.signal }),
      });
      const output: Buffer[] = []; let length = 0; let failed = false;
      const timer = setTimeout(() => { failed = true; child.kill('SIGKILL'); }, 12000);
      child.stdout.on('data', bytes => { length += bytes.length; if (length > 4096) { failed = true; child.kill('SIGKILL'); } else output.push(bytes); });
      child.on('error', () => { failed = true; });
      child.stdin.on('error', () => { failed = true; });
      child.once('close', code => { clearTimeout(timer); if (failed || code !== 0) reject(new Error('Customer model transport unavailable')); else resolve(Buffer.concat(output).toString('utf8')); });
      // Private delegation tokens travel only over pinned SSH stdin, never argv or logs.
      child.stdin.end(JSON.stringify(data));
    });
  };
  const authorize = async (sessionId: string) => {
    await deps.assertOwner();
    const output = await rpc(guestPrelude + `const file=path.join(root,'ipc/sdk-ipc.json');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let cfg;try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==process.getuid()||(st.mode&63)||st.size>16384)throw Error();cfg=JSON.parse(fs.readFileSync(fd,'utf8'))}finally{fs.closeSync(fd)}if(typeof cfg.token!=='string'||!cfg.token)throw Error();const res=await fetch('http://127.0.0.1:49117/customer-guest/session-authority',{method:'POST',headers:{'content-type':'application/json','x-aglit-sdk-authorization':cfg.token},body:JSON.stringify({sessionId:data.sessionId}),signal:AbortSignal.timeout(8000)});if(!res.ok)throw Error();const result=await res.json();if(Object.keys(result).sort().join(',')!=='${deps.localInstallationId ? 'local_installation_id,sessionId' : 'ownerId,sessionId'}'||result.sessionId!==data.sessionId||typeof result.${deps.localInstallationId ? 'local_installation_id' : 'ownerId'}!=='string')throw Error();process.stdout.write(JSON.stringify(result));` + guestEnd, { sessionId });
    const result = JSON.parse(output);
    if ((deps.localInstallationId ? result.local_installation_id !== deps.localInstallationId || deps.ownerId !== deps.localInstallationId : result.ownerId !== deps.ownerId) || result.sessionId !== sessionId) throw new Error('Customer session denied');
    // ownerId here partitions the native encrypted vault. It is not a backend identity.
    return { ownerId: deps.ownerId, sessionId };
  };
  const proxyProvider = deps.provider === 'grok' ? 'grok' : 'codex';
  const inference = browserOnly ? undefined : await (async () => deps.provider === 'gemini' ? createCustomerGeminiInference({
    root: path.join(app.getPath('userData'), 'protected-gemini-inference'),
    node: path.join(process.resourcesPath, 'app.asar.unpacked', 'dist-electron', 'runtime', 'node'),
    workerPath: path.join(process.resourcesPath, 'app.asar.unpacked', 'dist-electron', 'desktop-app', 'electron', 'customer-gemini-worker.js'),
    ownerId: deps.ownerId, model: deps.model, assertOwner: deps.assertOwner, authorizeGuestSession: authorize,
    credential: () => deps.accounts.credential(deps.ownerId, deps.selectedAccountId, 'gemini'),
    rotateCredential: bytes => deps.accounts.rotateCredential(deps.ownerId, deps.selectedAccountId, bytes, 'gemini'),
  }) : await createCustomerLocalInference({
    ownerId: deps.ownerId, accountId: deps.selectedAccountId, model: deps.model, provider: proxyProvider,
    codexCliPath: deps.codexCliPath, assertOwner: deps.assertOwner, isManagedHost: deps.isManagedHost,
    fleetPublicKeys: deps.fleetPublicKeys,
    credential: () => deps.accounts.credential(deps.ownerId, deps.selectedAccountId, proxyProvider),
    rotateCredential: bytes => deps.accounts.rotateCredential(deps.ownerId, deps.selectedAccountId, bytes, proxyProvider),
    authorizeGuestSession: authorize,
  }))().catch(() => { deps.signal.removeEventListener('abort', abort); throw new Error('Customer model transport unavailable'); });
  const token = randomBytes(32); const delegation = Buffer.from(token.toString('hex'), 'ascii'); const connectionId = randomUUID();
  const browser = browserAccountId ? createCustomerNativeBrowserAuthority({
    ownerId: deps.ownerId, accountId: browserAccountId, signal: lifetime.signal,
    assertLive: deps.assertLive, assertOwner: deps.assertOwner, authorizeGuestSession: authorize,
    credential: () => deps.accounts.credential(deps.ownerId, browserAccountId, 'codex'),
  }) : undefined;
  const bridge = http.createServer((req, res) => {
    const requestLife = new AbortController();
    res.once('close', () => requestLife.abort());
    void (async () => {
      await deps.assertLive(); await deps.assertOwner();
      const provided = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
      const expected = Buffer.concat([Buffer.from('Bearer '), delegation]); const actual = Buffer.from(provided);
      const count = (header: string) => req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === header).length;
      if (lifetime.signal.aborted || count('authorization') !== 1 || actual.length !== expected.length || !timingSafeEqual(actual, expected)) { res.writeHead(401); res.end(); return; }
      const url = req.url ?? '';
      if (req.method === 'GET' && url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, authMode: localBrowserScope ? 'customer-local-owner' : 'customer-account', nativeBrowser: Boolean(browser) })); return;
      }
      if (req.method === 'GET' && url.startsWith('/backend-api/aura/')) {
        if (!browser || count('x-aglit-session-id') !== 1 || count('x-aglit-guest-session-id') !== 1 ||
            typeof req.headers['x-aglit-session-id'] !== 'string' || typeof req.headers['x-aglit-guest-session-id'] !== 'string')
          { res.writeHead(403); res.end(); return; }
        const response = await browser.dispatch(url, req.headers['x-aglit-guest-session-id'], req.headers['x-aglit-session-id'], requestLife.signal);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        if (response.body) await pipeline(Readable.fromWeb(response.body as any), res); else res.end();
        return;
      }
      if (browserOnly || !inference) { res.writeHead(403); res.end(); return; }
      if (req.method === 'POST' && url === '/backend-api/codex/preflight') {
        res.writeHead(204); res.end(); return;
      }
      if (req.method === 'GET' && ['/v1/models', '/backend-api/codex/models'].includes(url)) {
        const catalog = 'catalog' in inference ? await inference.catalog() : { models: [{ id: deps.model, name: deps.model }], defaultModel: deps.model };
        await deps.assertLive(); await deps.assertOwner();
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ object: 'list', default_model: catalog.defaultModel, data: catalog.models.map(model => ({ ...model, object: 'model', owned_by: deps.provider })) })); return;
      }
      const requestPath = ['/v1/responses', '/backend-api/codex/responses'].includes(url) ? '/v1/responses' : url === '/v1/chat/completions' ? '/v1/chat/completions' : null;
      if (req.method !== 'POST' || !requestPath || count('x-aglit-session-id') !== 1 || typeof req.headers['x-aglit-session-id'] !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(req.headers['x-aglit-session-id'])) { res.writeHead(403); res.end(); return; }
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > 1024 * 1024) { res.writeHead(413); res.end(); return; } chunks.push(chunk); }
      const dispatched = await inference.dispatch(req.headers['x-aglit-session-id'], requestPath, Buffer.concat(chunks), requestLife.signal);
      try {
        const headers: Record<string, string> = {};
        for (const name of ['content-type', 'cache-control']) { const value = dispatched.response.headers.get(name); if (value) headers[name] = value; }
        res.writeHead(dispatched.response.status, headers);
        if (dispatched.response.body) await pipeline(Readable.fromWeb(dispatched.response.body as any), res); else res.end();
      } finally { await dispatched.release(); }
    })().catch(() => { if (!res.headersSent) res.writeHead(503); res.end(); });
  });
  bridge.requestTimeout = 15000; bridge.headersTimeout = 10000;
  let tunnel: ReturnType<typeof spawn> | undefined; let closed = false;
  const close = async () => {
    if (closed) return; closed = true; lifetime.abort(); deps.signal.removeEventListener('abort', abort);
    browser?.close();
    if (tunnel && tunnel.exitCode === null && tunnel.signalCode === null) {
      const child = tunnel;
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
        child.once('close', () => { clearTimeout(timer); resolve(); });
        child.kill('SIGTERM');
      });
    }
    try {
      bridge.closeAllConnections(); await new Promise<void>(resolve => { if (!bridge.listening) resolve(); else bridge.close(() => resolve()); });
      await inference?.dispose();
    } finally {
      token.fill(0); delegation.fill(0);
      await rpc(guestPrelude + `const file=path.join(root,'customer-model-transport.json');try{const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let value;try{value=JSON.parse(fs.readFileSync(fd,'utf8'))}finally{fs.closeSync(fd)}if(value.connectionId===data.connectionId)fs.unlinkSync(file)}catch(e){if(e.code!=='ENOENT')throw e}` + guestEnd, { connectionId }, true).catch(() => undefined);
    }
  };
  lifetime.signal.addEventListener('abort', () => { void close(); }, { once: true });
  try {
    await new Promise<void>((resolve, reject) => { bridge.once('error', () => reject(new Error('Transport unavailable'))); bridge.listen(0, '127.0.0.1', resolve); });
    const address = bridge.address(); if (!address || typeof address === 'string') throw new Error('Transport unavailable');
    tunnel = spawn('/usr/bin/ssh', [...deps.sshArgs, '-o', 'ExitOnForwardFailure=yes', '-N', '-T', '-R', `127.0.0.1:49281:127.0.0.1:${address.port}`, deps.destination], { stdio: 'ignore', signal: lifetime.signal });
    tunnel.on('error', () => { void close(); }); tunnel.once('close', () => { if (!closed) void close(); });
    await rpc(guestPrelude + `let ready=false;for(let i=0;i<20;i++){try{const r=await fetch('http://127.0.0.1:49281/health',{headers:{authorization:'Bearer '+data.token},signal:AbortSignal.timeout(300)});if(r.status===200){const h=await r.json();if(h.ok===true){ready=true;break}}}catch{}await new Promise(r=>setTimeout(r,200))}if(!ready)throw Error();const st=fs.lstatSync(root);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&63))throw Error();const file=path.join(root,'customer-model-transport.json');const temp=file+'.'+data.connectionId;fs.writeFileSync(temp,JSON.stringify(data),{mode:384,flag:'wx'});fs.renameSync(temp,file);` + guestEnd, { version: 2, purpose: browserOnly ? 'browser-only' : 'inference', baseUrl: 'http://127.0.0.1:49281', token: delegation.toString('ascii'), connectionId });
    await rpc(guestPrelude + `const cp=require('child_process');const label='ai.aglit.customer-guest.'+data.vmId;const uid=process.getuid();const rootApp=path.dirname(root);const plist=path.join(rootApp,'runtime.plist');const actual=cp.execFileSync('/usr/libexec/PlistBuddy',['-c','Print :Label',plist],{encoding:'utf8'}).trim();if(actual!==label)throw Error();cp.execFileSync('/bin/launchctl',['kickstart','-k','gui/'+uid+'/'+label],{stdio:'ignore'});` + guestEnd, { vmId: deps.enrollmentVMId });
    await deps.assertLive();
    // The private SDK proves either the native enrollment or an actual account.
    const configuration = browserOnly ? Promise.resolve(undefined) : configureCustomerGuest({ ...deps, rpc, signal: lifetime.signal,
      isClosed: () => closed, provider: deps.provider });
    // Attach a failure handler even if native composition has not yet subscribed.
    void configuration.catch(() => close().catch(() => undefined));
    return { close, configuration };
  } catch { await close(); throw new Error('Customer model transport unavailable'); }
}
