import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseCustomerMacModelSelection } from './customer-mac-model-selection-contract';
import { readCustomerGuestLocalOwner } from '../api/src/services/user/customer-guest-local-owner';
import { createCustomerLocalInference } from './customer-local-inference';
import {acquireCustomerCodexSession,parseCustomerCodexSessionCredential,CustomerCodexLegacySessionError,type CustomerCodexSession} from './customer-codex-session';
import {acquireCustomerGrokSession,CustomerGrokLegacySessionError,type CustomerGrokSession} from './customer-grok-session';
import {customerGuestAccountRotation} from './customer-guest-account-rotation';
import {parseOAuthProxyCredential} from '../../model-proxy-service/src/oauth-proxy-library';
import {ensureCustomerGuestCapturePermissions} from './customer-guest-capture-permissions';
import { createCustomerNativeBrowserAuthority } from './customer-native-browser-authority';
import { usesCustomerDevelopmentCodexAccount } from '../api/src/services/provider/customer-development-codex-account';
import { customerDevelopmentCodexAuthPath, parseCustomerDevelopmentCodexAuthRequest, parseCustomerDevelopmentCodexAuthTokens } from './customer-guest-service-contract';

/** Updateable, verified guest worker ABI. The installed native supervisor admits
 * this code from its exact signed runtime generation, keeps one fixed broker,
 * and drains previous worker handles before closing them. This module never
 * listens on the shared port, creates its connection/token, or selects a release.
 * Its native caller supplies the broker capability; full actual owner/account/SDK
 * session and browser policy checks remain inside the worker before dispatch. */
export async function createCustomerMacGuestModelWorker(deps: {
  profile: string; codexCliPath: string; nodePath: string;
  signal: AbortSignal; supportsPoolOnly?: true;
  /** Stable native broker revalidates its private token/socket and original owner. Never a request/role boolean. */
  admitBrokerRequest(request: IncomingMessage): Promise<void>;
}) {
  if (process.platform !== 'darwin' || process.env.AGLIT_LOCAL_GUEST !== '1' || deps.signal.aborted || typeof deps.admitBrokerRequest !== 'function') throw new Error('Native Mac VM required');
  const owner = readCustomerGuestLocalOwner();
  if (!owner || owner.kind !== 'customer-local-guest-owner-v1') return null;
  const home = os.homedir(), expected = path.join(home, 'Library/Application Support/Aglit Customer Guest/profile');
  if (deps.profile !== expected) throw new Error('Fixed native guest profile required');
  const assertNativeOwner = () => {
    if (JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner)) throw new Error('Original native guest enrollment changed');
  };
  const assertOwner = async () => { assertNativeOwner(); };
  const stamp = (st: fs.Stats) => [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs, st.uid, st.mode, st.nlink].join(':');
  const privateDirectory = (directory: string) => {
    const st = fs.lstatSync(directory);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== owner.guestUid || (st.mode & 0o077) || fs.realpathSync(directory) !== directory)
      throw new Error('Private guest directory required');
  };
  const read = (file: string, maximum: number) => {
    // Fixed software/account roots are admitted individually by callers; every
    // parent below the native home must remain a canonical guest-owned directory.
    const relative = path.relative(home, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Fixed guest private file required');
    let parent = path.dirname(file);
    while (parent !== home) { const st = fs.lstatSync(parent); if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== owner.guestUid || (st.mode & 0o022) || fs.realpathSync(parent) !== parent) throw new Error('Native guest private parents required'); parent = path.dirname(parent); }
    privateDirectory(path.dirname(file));
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.uid !== owner.guestUid || st.nlink !== 1 || (st.mode & 0o777) !== 0o600 || st.size < 1 || st.size > maximum || fs.realpathSync(file) !== file)
        throw new Error('Original guest private file required');
      const bytes = fs.readFileSync(fd);
      if (stamp(fs.fstatSync(fd)) !== stamp(st) || stamp(fs.lstatSync(file)) !== stamp(st)) { bytes.fill(0); throw new Error('Guest private file changed'); }
      return bytes;
    } finally { fs.closeSync(fd); }
  };
  const json = (file: string, maximum = 4096) => { const b = read(file, maximum); try { return JSON.parse(b.toString('utf8')); } finally { b.fill(0); } };
  const selectionFile = path.join(expected, 'mac-model-selection.json');
  const readSelection = () => {
    privateDirectory(expected);
    if (!fs.lstatSync(selectionFile, { throwIfNoEntry: false })) return null;
    return parseCustomerMacModelSelection(json(selectionFile), owner);
  };
  const selection = readSelection();
  if (!selection && !deps.supportsPoolOnly) return null;
  const pinnedSelection = JSON.stringify(selection);
  const lifetime = new AbortController(); let closed = false, closing: Promise<void> | undefined;
  const live = async () => {
    if (closed || deps.signal.aborted) throw new Error('Original guest worker revoked');
    await assertOwner();
    if (JSON.stringify(readSelection()) !== pinnedSelection) throw new Error('Selected guest account changed');
  };
  await live();
  const account = (provider: 'codex' | 'grok' | 'muse' | 'antigravity' | 'claude', accountId: string) => {
    const ledger = path.join(expected, 'provider-account-copies', provider + '.json');
    const file = path.join(home, '.' + provider, provider === 'claude' ? '.credentials.json' : 'auth.json');
    const receipt = json(ledger);
    if (!receipt || Object.keys(receipt).sort().join(',') !== 'accountId,hostBinding,installationId,provider,sha,state,version,vmId' ||
        receipt.version !== 1 || receipt.state !== 'ready' || receipt.provider !== provider || receipt.accountId !== accountId ||
        ['installationId', 'hostBinding', 'vmId'].some(k => receipt[k] !== owner[k as keyof typeof owner]) || !/^[a-f0-9]{64}$/.test(receipt.sha))
      throw new Error('Original copied guest account required');
    if(provider==='codex'||provider==='grok'){
      const rotation=customerGuestAccountRotation({home,profile:expected,owner,provider,accountId,assertOwner:assertNativeOwner,read,
        credentialAccountId:(bytes,expectedAccount)=>provider==='codex'?parseCustomerCodexSessionCredential(bytes,expectedAccount).account_id:(parseOAuthProxyCredential(bytes,'grok'),null)});
      rotation.credential().fill(0);return rotation;
    }
    const credential = () => { const current = json(ledger), bytes = read(file, 1048576); if (Object.keys(current).sort().join(',') !== Object.keys(receipt).sort().join(',') ||
        Object.keys(receipt).filter(k => k !== 'sha').some(k => current[k] !== receipt[k]) || createHash('sha256').update(bytes).digest('hex') !== current.sha) { bytes.fill(0); throw new Error('Copied guest account changed'); } return bytes; };
    credential().fill(0);
    const replace = (target: string, bytes: Buffer) => {
      const original = fs.lstatSync(target), temp = target + '.' + randomUUID();
      const fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600), owned = fs.fstatSync(fd);
      try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); if (stamp(fs.lstatSync(target)) !== stamp(original)) throw new Error('Guest account changed during refresh'); fs.renameSync(temp, target); const parent=fs.openSync(path.dirname(target),fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(parent)}finally{fs.closeSync(parent)} }
      finally { fs.closeSync(fd); try { const st = fs.lstatSync(temp); if (st.dev === owned.dev && st.ino === owned.ino) fs.unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
    };
    return { credential, rotate(bytes: Buffer) { const current = json(ledger); credential().fill(0); replace(file, bytes);
      const next = Buffer.from(JSON.stringify({ ...current, sha: createHash('sha256').update(bytes).digest('hex') })); try { replace(ledger, next); } finally { next.fill(0); } } };
  };
  let selected: ReturnType<typeof account> | undefined = selection ? account(selection.provider, selection.accountId) : undefined;
  if (selected && selection?.provider === 'claude') {
    const bytes = selected.credential();
    try { if (JSON.parse(bytes.toString('utf8')).kind !== 'aglit-oauth-library-credential-v1') selected = undefined; }
    finally { bytes.fill(0); }
  }
  const browserAccount = selection?.browserAccountId ? account('codex', selection.browserAccountId) : undefined;
  if (selection) await ensureCustomerGuestCapturePermissions({profile:expected,owner,workerPath:path.join(__dirname,'customer-mac-guest-worker.js'),signal:deps.signal,assertLive:live});
  const codexAccount=selection?.provider==='codex'?selected:browserAccount;
  const codexAccountId=selection?.provider==='codex'?selection.accountId:selection?.browserAccountId;
  let codexSession:CustomerCodexSession|undefined;
  let grokSession:CustomerGrokSession|undefined;
  const authorize = async (sessionId: string, poolModel?: string) => {
    await live(); if (closed || !/^[A-Za-z0-9._-]{1,128}$/.test(sessionId)) throw new Error('Guest session denied');
    const sdk = json(path.join(expected, 'ipc/sdk-ipc.json'), 16384);
    if (typeof sdk.token !== 'string' || !sdk.token || sdk.token.length > 1024 || /[\r\n]/.test(sdk.token)) throw new Error('Native private SDK required');
    const response = await fetch('http://127.0.0.1:49117/customer-guest/session-authority', { method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-aglit-sdk-authorization': sdk.token,
        ...(poolModel ? { 'x-aglit-guest-pool-model': poolModel } : {}) }, body: JSON.stringify({ sessionId }),
      signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)]) });
    if (!response.ok) {
      const refusal = await response.json().catch(() => null) as { error?: unknown } | null;
      throw new Error('Actual configured guest session required (' + response.status + ' ' + String(refusal?.error ?? '').slice(0, 80) + ')');
    }
    const value = await response.json(); await live();
    const keys = poolModel ? 'deviceId,local_installation_id,sessionId' : 'local_installation_id,sessionId';
    if (!value || typeof value !== 'object' || Object.keys(value).sort().join(',') !== keys || !('local_installation_id' in value) || value.local_installation_id !== owner.installationId || !('sessionId' in value) || value.sessionId !== sessionId)
      throw new Error('Native guest session scope differs');
    if (poolModel) {
      if (!('deviceId' in value) || typeof value.deviceId !== 'string' || !value.deviceId.trim()) throw new Error('Enrolled device required');
      const { setLocalSessionDeviceId } = await import('@aglit-ai/runtime-api/node/conversations/session-config-utils');
      setLocalSessionDeviceId(value.deviceId);
    }
    return { ownerId: owner.installationId, sessionId };
  };
  let inference: Awaited<ReturnType<typeof createCustomerLocalInference>> | undefined;
  const browser = selection?.browserAccountId && browserAccount ? createCustomerNativeBrowserAuthority({ ownerId: owner.installationId, accountId: selection.browserAccountId,
    signal: lifetime.signal, assertLive: live, assertOwner, authorizeGuestSession: authorize, credential:()=>{if(!codexSession)throw Error('Original guest ChatGPT session unavailable');return codexSession.credential()},
    refreshCredential:()=>{if(!codexSession)throw Error('Original guest ChatGPT session unavailable');return codexSession.refresh()} }) : undefined;
  const handle = (req: IncomingMessage, res: ServerResponse) => { const caller = new AbortController(); res.once('close', () => caller.abort()); return (async () => {
    await deps.admitBrokerRequest(req); await live(); if (closed) throw new Error('Guest models closed');
    const count = (name: string) => req.rawHeaders.filter((_, i) => i % 2 === 0 && req.rawHeaders[i].toLowerCase() === name).length;
    const connectionHeader = 'x-aglit-model-connection-id';
    const poolRequest = req.headers[connectionHeader] === 'local:aglit-account-pool';
    if (count(connectionHeader) > 1 || (!selection && !poolRequest) ||
        (poolRequest && (req.method !== 'POST' || req.url !== '/v1/responses' || count(connectionHeader) !== 1))) {
      res.writeHead(403); res.end(); return;
    }
    if (selection && req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ kind: 'customer-mac-guest-model-worker-v1',
        installationId: owner.installationId, vmId: owner.vmId, enrollmentRevision: owner.enrollmentRevision,
        provider: selection.provider, accountId: selection.accountId, model: selection.model })); return;
    }
    if (req.method === 'GET' && (req.url ?? '').startsWith('/backend-api/aura/')) {
      if (!browser || count('x-aglit-session-id') !== 1 || count('x-aglit-guest-session-id') !== 1 ||
          typeof req.headers['x-aglit-session-id'] !== 'string' || typeof req.headers['x-aglit-guest-session-id'] !== 'string') { res.writeHead(403); res.end(); return; }
      const result = await browser.dispatch(req.url!, req.headers['x-aglit-guest-session-id'], req.headers['x-aglit-session-id'], caller.signal);
      res.writeHead(result.status, Object.fromEntries(result.headers)); if (result.body) await pipeline(Readable.fromWeb(result.body as any), res); else res.end(); return;
    }
    if (req.method === 'POST' && req.url === customerDevelopmentCodexAuthPath) {
      // This request has the stable broker's original active-job permit. Source
      // mode alone grants nothing: recheck the selected owner/account and SDK
      // session before touching the sole native refresh owner.
      if (!selection || !usesCustomerDevelopmentCodexAccount() || selection.provider !== 'codex' || !codexSession || !codexAccount ||
          count('x-aglit-session-id') !== 1 || typeof req.headers['x-aglit-session-id'] !== 'string') {
        res.writeHead(403); res.end(); return;
      }
      const chunks: Buffer[] = []; let size = 0;
      let request: ReturnType<typeof parseCustomerDevelopmentCodexAuthRequest>;
      try {
        for await (const chunk of req) {
          size += chunk.length; if (size > 4096) throw new Error('Development credential request budget exceeded');
          chunks.push(Buffer.from(chunk));
        }
        const bytes = Buffer.concat(chunks);
        try { request = parseCustomerDevelopmentCodexAuthRequest(JSON.parse(bytes.toString('utf8'))); }
        finally { bytes.fill(0); }
      } finally { for (const chunk of chunks) chunk.fill(0); }
      const sessionId = req.headers['x-aglit-session-id'];
      await authorize(sessionId); await deps.admitBrokerRequest(req); await live();
      if (caller.signal.aborted) throw new Error('Original development request revoked');
      const original = codexAccount.credential();
      try {
        const tokens = parseCustomerCodexSessionCredential(original, request.expectedAccountId ?? undefined);
        // The account slot comes from the native selection; an expected ID only
        // detects a changed conversation account and never admits credentials.
        if (request.refresh && tokens.account_id !== request.expectedAccountId) throw new Error('Original development account changed');
      } finally { original.fill(0); }
      if (request.refresh && !await codexSession.refresh()) throw new Error('Original development account refresh unavailable');
      const bytes = await codexSession.credential();
      try {
        const tokens = parseCustomerCodexSessionCredential(bytes, request.expectedAccountId ?? undefined);
        await authorize(sessionId); await deps.admitBrokerRequest(req); await live();
        if (caller.signal.aborted || !usesCustomerDevelopmentCodexAccount()) throw new Error('Original development request revoked');
        const result = parseCustomerDevelopmentCodexAuthTokens({ accessToken: tokens.access_token, chatgptAccountId: tokens.account_id });
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(result)); return;
      } finally { bytes.fill(0); }
    }
    if (!inference && !poolRequest) { res.writeHead(403); res.end(); return; }
    if (selection && inference && req.method === 'GET' && ['/v1/models', '/backend-api/codex/models'].includes(req.url ?? '')) {
      const catalog = 'catalog' in inference ? await inference.catalog() : { models: [{ id: selection.model, name: selection.model }], defaultModel: selection.model };
      const { models } = catalog;
      await live();
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ object: 'list', default_model: catalog.defaultModel,
        data: models.map(model => ({ id: model.id, name: model.name,
        object: 'model', owned_by: selection.provider })) })); return;
    }
    if (req.method === 'POST' && req.url === '/backend-api/codex/preflight') { res.writeHead(204); res.end(); return; }
    const requestPath = ['/v1/responses', '/backend-api/codex/responses'].includes(req.url ?? '') ? '/v1/responses' : req.url === '/v1/chat/completions' ? '/v1/chat/completions' : null;
    if (req.method !== 'POST' || !requestPath || count('x-aglit-session-id') !== 1 || typeof req.headers['x-aglit-session-id'] !== 'string') { res.writeHead(403); res.end(); return; }
    const chunks: Buffer[] = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > 1048576) throw new Error('Guest request budget exceeded'); chunks.push(chunk); }
    const bytes = Buffer.concat(chunks);
    const sessionId = req.headers['x-aglit-session-id'];
    const dispatchPool = async () => {
      const body = JSON.parse(bytes.toString('utf8'));
      if (typeof body?.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(body.model)) throw new Error('Pool model required');
      const check = async () => {
        await authorize(sessionId, body.model);
        await deps.admitBrokerRequest(req);
        await live();
      };
      const { aglitAccountPoolConnections } = await import('../api/src/services/provider/aglit-account-pool-connection');
      const [pool] = await aglitAccountPoolConnections({ userDataPath: expected, assertOwner: check });
      if (!pool) throw new Error('Guest pool unavailable');
      return pool.dispatch(body, AbortSignal.any([caller.signal, lifetime.signal]));
    };
    try { const result = poolRequest ? await dispatchPool() : await inference!.dispatch(sessionId, requestPath, bytes, caller.signal); try {
      const headers: Record<string, string> = {}; for (const name of ['content-type', 'cache-control']) { const value = result.response.headers.get(name); if (value) headers[name] = value; }
      res.writeHead(result.response.status, headers); if (result.response.body) await pipeline(Readable.fromWeb(result.response.body as any), res); else res.end();
    } finally { await result.release(); } } finally { bytes.fill(0); }
  })().catch((error: unknown) => {
    // An empty 503 reached the chat as "Unknown error" and left no trace of which check refused it.
    const reason = String(error instanceof Error ? error.message : error).slice(0, 300);
    console.warn('[CustomerMacGuestModels] Request unavailable', {
      reason, method: req.method, path: (req.url ?? '').split('?')[0].slice(0, 120), status: 503, sent: res.headersSent });
    if (res.headersSent) { res.end(); return; }
    res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: { code: 'guest_model_unavailable', message: 'Guest model worker unavailable: ' + reason } }));
  }); };
  let starting: Promise<void> | undefined;
  const abort = () => { lifetime.abort(); void close().catch(() => undefined); };
  const close = () => closing ??= (async () => {
    closed = true; lifetime.abort(); browser?.close(); deps.signal.removeEventListener('abort', abort);
    await starting?.catch(() => undefined); try{await inference?.dispose()}finally{try{await grokSession?.close()}finally{await codexSession?.close()}}
  })();
  deps.signal.addEventListener('abort', abort, { once: true }); if (deps.signal.aborted) abort();
  try {
    starting = (async () => { if (!selection) return; if(codexAccount)codexSession=await acquireCustomerCodexSession({home:path.join(home,'.codex'),legacyRoots:['protected-local-inference','protected-local-inference-source-development'].map(name=>path.join(expected,name)),binding:JSON.stringify({...owner,accountId:codexAccountId}),assertOwner,credential:codexAccount.credential,rotateCredential:codexAccount.rotate});
      if(selected&&selection.provider==='grok'){
        const credential=selected.credential();let usesLibrary=false;
        try{usesLibrary=JSON.parse(credential.toString('utf8'))?.kind==='aglit-oauth-library-credential-v1'}finally{credential.fill(0)}
        if(usesLibrary)grokSession=await acquireCustomerGrokSession({home:path.join(home,'.grok'),binding:JSON.stringify({...owner,provider:'grok',accountId:selection.accountId}),
          legacyRoots:['protected-local-inference','protected-local-inference-source-development'].map(name=>path.join(expected,name)),
          executable:path.join(process.resourcesPath,'cli-proxy-api','cli-proxy-api'),signal:lifetime.signal,assertOwner,credential:selected.credential,rotateCredential:selected.rotate});
      }
      if (selected) inference = await createCustomerLocalInference({
      ownerId: owner.installationId, accountId: selection.accountId, provider: selection.provider, model: selection.model,
      codexCliPath: deps.codexCliPath, assertOwner: live, isManagedHost: () => false,
      credential: selected.credential, rotateCredential: selected.rotate, authorizeGuestSession: authorize,
      credentialLocation: path.join(home, '.' + selection.provider, selection.provider === 'claude' ? '.credentials.json' : 'auth.json'),
      ...(selection.provider==='codex'?{codexSession}:{}),...(grokSession?{grokSession}:{}), }); })();
    await starting; await live(); if (closed || deps.signal.aborted) throw new Error('Guest worker revoked during startup');
    return Object.freeze({ kind: 'customer-mac-guest-model-worker-v1' as const, handle, close,
      binding: Object.freeze({ installationId: owner.installationId, vmId: owner.vmId, enrollmentRevision: owner.enrollmentRevision,
        ...(selection ? { provider: selection.provider, accountId: selection.accountId, model: selection.model }
          : { poolOnly: true as const }) }), requestBodyDeadlineMs: 15000, maxRequestBytes: 1048576 });
  } catch(error) { await close(); if(error instanceof CustomerCodexLegacySessionError||error instanceof CustomerGrokLegacySessionError){console.warn('[CustomerGuestModelWorker] '+error.code+': '+error.message);throw error}throw new Error('Native guest models unavailable'); }
}
