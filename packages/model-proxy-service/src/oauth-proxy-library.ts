import { objectToolParameters as sharedObjectToolParameters } from '@aglit-ai/runtime-api/provider/response-tools';
import { parseMuseDeviceAuthorization } from './muse-device-authorization.js';
import {assertDirectoryAsync as assertOAuthDirectory, assertFileAsync as assertOAuthFile, createPrivateDirectoryAsync as createOAuthDirectory} from '../../host-setup-shared/src/native/oauth-proxy-filesystem.cjs';
import {customerOAuthDeviceOnlyProviders} from '@aglit-ai/host-setup-shared/contracts/customer-oauth-account';
import {parseMacStoreEngineEvent} from '@aglit-ai/host-setup-shared/contracts/customer-mac-store-engine';
import { accountModelDefault } from '@aglit-ai/host-setup-shared/contracts/account-model-default';
import { startGrokBrowserOAuth } from './grok-browser-oauth.js';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createServer, type Server } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { oauthProxyLibraryRelease, checkOAuthProxyExecutable } from '@aglit-ai/host-setup-shared/oauth-proxy-release';
export { oauthProxyLibraryRelease };

export type OAuthProxyProvider = 'codex' | 'grok' | 'muse' | 'antigravity' | 'claude';
export type OAuthProxyAccountView = {
  provider: OAuthProxyProvider;
  status: 'sign-in-required' | 'connected' | 'unavailable';
  models: { id: string; name: string }[];
  issue?: 'provider-setup-required';
  defaultModel?: string | null;
};
export class OAuthProxyLibraryError extends Error {
  nativeExit?: {code: number | null; signal: 'SIGTRAP' | 'SIGKILL' | 'SIGTERM' | 'SIGABRT' | 'SIGSEGV' | 'SIGBUS' | 'SIGILL' | null};
  constructor(readonly reason: 'unavailable' | 'http' | 'transport' | 'invalid-response' = 'unavailable',
    readonly httpStatus?: number, readonly phase?: 'start' | 'credential-import' | 'refresh' | 'credential-read') {
    super('OAuth provider connection unavailable');
  }
}
export class OAuthProxyCredentialProjectionError extends OAuthProxyLibraryError {
  constructor() { super('invalid-response', undefined, 'credential-read'); }
}
const providers = {
  codex: { channel: 'codex', route: 'codex-auth-url', hosts: ['auth.openai.com'] },
  grok: { channel: 'xai', route: 'xai-auth-url', hosts: ['auth.x.ai', 'accounts.x.ai'] },
  muse: { channel: 'meta', route: 'meta-auth-url', hosts: ['auth.meta.com', 'www.meta.com', 'meta.com'] },
  antigravity: { channel: 'antigravity', route: 'antigravity-auth-url', hosts: ['accounts.google.com'] },
  claude: { channel: 'claude', route: 'anthropic-auth-url', hosts: ['claude.ai', 'platform.claude.com', 'console.anthropic.com'] },
} as const;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
/** Pure credential shape projection; native custody remains the authority. */
export function parseOAuthProxyCredential(bytes:Buffer,provider:OAuthProxyProvider):{auth:Record<string,unknown>} {
  try {
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>1048576||!Object.hasOwn(providers,provider))throw failure();
    const envelope=object(JSON.parse(bytes.toString('utf8')));
    if(!envelope||Object.keys(envelope).sort().join(',')!=='auth,kind,provider'||envelope.kind!=='aglit-oauth-library-credential-v1'||
        envelope.provider!==provider||object(envelope.auth)?.type!==providers[provider].channel)throw failure();
    return envelope as {auth:Record<string,unknown>};
  }catch{throw failure()}
}
const failure = (reason?: OAuthProxyLibraryError['reason'], httpStatus?: number, phase?: OAuthProxyLibraryError['phase']) =>
  new OAuthProxyLibraryError(reason, httpStatus, phase);
const phaseFailure = (error: unknown, phase: NonNullable<OAuthProxyLibraryError['phase']>) =>
  error instanceof OAuthProxyLibraryError ? error.phase ? error : failure(error.reason, error.httpStatus, phase) : failure('unavailable', undefined, phase);
const stamp = (s: fs.Stats) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.uid, s.mode, s.nlink].join(':');

/** Function inputs are objects. Carry that root constraint into composition
 * branches for providers which inspect each branch without its parent schema.
 * Preserve every action alternative and the backend's authoritative validation.
 */
const objectToolParameters = (schema: unknown): unknown => {
  try { return sharedObjectToolParameters(schema); } catch { throw failure(); }
};

/** Native capability only. One helper/profile per protected account. The caller
 * binds its actual owner, encrypted vault and (for inference) guest session grant.
 * Neither executable/profile paths nor credential bytes are renderer inputs. */
export async function startOAuthProxyLibrary(deps: {
  provider: OAuthProxyProvider; executable: string; profileRoot: string; signal: AbortSignal;
  assertOwner(): Promise<unknown>;
  assertCredentialOwner?(): Promise<unknown>;
  persistCredential(bytes: Buffer): Promise<void>;
  credential?: Buffer;
  /** Native composition only: the signer the running app was published with. */
  macPublisherRequirement?: string;
}) {
  await deps.assertOwner(); deps.signal.throwIfAborted();
  if (!Object.hasOwn(providers, deps.provider)) throw failure();
  const expected = oauthProxyLibraryRelease.executableSha256[`${process.platform}-${process.arch}`];
  if (!expected || !path.isAbsolute(deps.executable) || !path.isAbsolute(deps.profileRoot)) throw failure();
  const [executable, root] = await Promise.all([assertOAuthFile(deps.executable, false), assertOAuthDirectory(deps.profileRoot)]);
  if (!executable.isFile() || executable.isSymbolicLink() || executable.size > 256 * 1024 * 1024 ||
      (process.platform !== 'win32' && !(executable.mode & 0o111)) ||
      !root.isDirectory() ||
      stamp(fs.lstatSync(deps.executable)) !== stamp(executable)) throw failure();
  const admission = checkOAuthProxyExecutable(fs.readFileSync(deps.executable), `${process.platform}-${process.arch}`);
  const mas = process.platform==='darwin'&&(process as typeof process&{readonly mas?:boolean}).mas===true;
  if(mas){
    const resources=(process as typeof process&{readonly resourcesPath?:string}).resourcesPath;
    if(typeof resources!=='string'||!path.isAbsolute(resources)||path.resolve(resources)!==resources||deps.executable!==path.join(resources,'cli-proxy-api/cli-proxy-api'))throw failure();
    await new Promise<void>((resolve,reject)=>execFile(path.join(resources,'store-vm-engine'),['--verify-oauth-library'],
      {signal:deps.signal,timeout:30000,maxBuffer:4096,encoding:'utf8',env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}},(error,stdout,stderr)=>{
        try{if(error||stderr||stdout.length>4096)throw failure();const value=parseMacStoreEngineEvent(JSON.parse(stdout));if(value.phase!=='oauth-library-ready')throw failure();resolve()}catch{reject(failure())}
      }));
  } else if (admission === 'publisher-required') {
    await new Promise<void>((resolve, reject) => execFile('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures',
      '-R', deps.macPublisherRequirement ?? oauthProxyLibraryRelease.macPublisherRequirement, deps.executable],
    { signal: deps.signal, timeout: 30000, maxBuffer: 4096 }, error => error ? reject(failure()) : resolve()));
  }
  await deps.assertOwner(); deps.signal.throwIfAborted();
  if (stamp(fs.lstatSync(deps.executable)) !== stamp(executable)) throw failure();
  const directory = fs.mkdtempSync(path.join(deps.profileRoot, 'oauth-library-'));
  // mkdtemp inherits the verified private parent DACL on Windows.
  const directoryStamp = await assertOAuthDirectory(directory);
  const removeDirectory = async () => {
    let current: fs.Stats;
    try { current = fs.lstatSync(directory); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    if (current.dev !== directoryStamp.dev || current.ino !== directoryStamp.ino ||
        current.isSymbolicLink()) throw failure();
    await assertOAuthDirectory(directory);
    fs.rmSync(directory, { recursive: true });
  };
  const authDirectory = path.join(directory, 'auth'); await createOAuthDirectory(authDirectory);
  const lifetime = new AbortController();
  const apiKey = randomBytes(32).toString('hex'), managementKey = randomBytes(32).toString('hex');
  let callbackServer: Server | undefined;
  let browserLogin: Awaited<ReturnType<typeof startGrokBrowserOAuth>> | undefined;
  let active = true, closing: Promise<void> | undefined, loginState: string | undefined;
  let oauthAuthorized = false, loginPending = false;
  let persisted: string | undefined, flushPending: Promise<void> | undefined;
  const originalIdentity = new Map<string, string>();
  const assertAccountIdentity = (auth: Record<string, unknown>) => {
    const identity = [
      ['sub', auth.sub],
      ['account_id', auth.account_id],
      ['email', typeof auth.email === 'string' ? auth.email.trim().toLowerCase() : undefined],
    ] as const;
    for (const [key, value] of identity) {
      if (typeof value !== 'string' || !value || value.length > 512) continue;
      const expected = originalIdentity.get(key);
      if (expected && expected !== value) throw failure('invalid-response');
    }
    for (const [key, value] of identity) {
      if (!originalIdentity.has(key) && typeof value === 'string' && value && value.length <= 512)
        originalIdentity.set(key, value);
    }
  };
  let refreshPending: Promise<void> | undefined;
  let refreshUncertain = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const live = async () => {
    if (!active || lifetime.signal.aborted || deps.signal.aborted) throw failure();
    await deps.assertOwner();
    if (!active || lifetime.signal.aborted || deps.signal.aborted) throw failure();
    for (const directory of [deps.profileRoot, authDirectory]) {
      await assertOAuthDirectory(directory);
    }
  };
  const privateCredential = async (): Promise<Buffer | null> => {
    await assertOAuthDirectory(authDirectory);
    const entries = fs.readdirSync(authDirectory).filter(name => name.endsWith('.json'));
    if (!entries.length) return null;
    if (entries.length !== 1) throw failure();
    const file = path.join(authDirectory, entries[0]);
    if(process.platform === 'win32')await assertOAuthFile(file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      let before = fs.fstatSync(fd);
      if (!before.isFile() || before.nlink !== 1 || (process.platform !== 'win32' && (before.uid !== process.getuid?.() || (before.mode & 0o022))) ||
          before.size < 1 || before.size > 1048576 || (process.platform === 'win32' ? fs.realpathSync(file).toLowerCase() !== file.toLowerCase() : fs.realpathSync(file) !== file)) throw failure();
      // Some vendor OAuth writers use 0644 inside this private 0700 profile.
      // Tighten only the verified, unlinked native account file before reading.
      if (stamp(fs.lstatSync(file)) !== stamp(before)) throw failure();
      if (process.platform !== 'win32' && (before.mode & 0o077)) { fs.fchmodSync(fd, 0o600); before = fs.fstatSync(fd); }
      const bytes = fs.readFileSync(fd);
      try {
        if (stamp(fs.fstatSync(fd)) !== stamp(before) || stamp(fs.lstatSync(file)) !== stamp(before) ||
            object(JSON.parse(bytes.toString('utf8')))?.type !== providers[deps.provider].channel) throw failure();
        return bytes;
      } catch { bytes.fill(0); throw failure(); }
    } finally { fs.closeSync(fd); }
  };
  const flush = (): Promise<void> => flushPending ??= (async () => {
    await (deps.assertCredentialOwner ?? deps.assertOwner)();
    const bytes = await privateCredential();
    if (!bytes) return;
    try {
      if (!oauthAuthorized) throw failure();
      const fingerprint = hash(bytes);
      if (fingerprint !== persisted) {
        const auth = JSON.parse(bytes.toString('utf8'));
        assertAccountIdentity(auth);
        const sealedInput = Buffer.from(JSON.stringify({ kind: 'aglit-oauth-library-credential-v1',
          provider: deps.provider, auth }));
        try { await deps.persistCredential(sealedInput); persisted = fingerprint; }
        finally { sealedInput.fill(0); }
      }
    } finally { bytes.fill(0); }
  })().catch(error => { throw phaseFailure(error, 'credential-read'); }).finally(() => { flushPending = undefined; });
  let port: number;
  const config = path.join(directory, 'config.json');
  let preparingPhase: 'start' | 'credential-import' = 'start';
  try {
  if (deps.credential) {
    preparingPhase = 'credential-import';
    const envelope = parseOAuthProxyCredential(deps.credential,deps.provider);
    assertAccountIdentity(envelope.auth);
    const bytes = Buffer.from(JSON.stringify(envelope.auth));
    try {
      fs.writeFileSync(path.join(authDirectory, 'account.json'), bytes, { flag: 'wx', mode: 0o600 });
      persisted = hash(bytes); oauthAuthorized = true;
    } finally { bytes.fill(0); }
  }
  preparingPhase = 'start';
  port = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer(); probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const address = probe.address();
      probe.close(error => error || !address || typeof address === 'string' ? reject(failure()) : resolve(address.port)); });
  });
  fs.writeFileSync(config, JSON.stringify({ 'config-version': 8,
    server: { host: '127.0.0.1', port, 'max-request-body-bytes': 4 * 1048576, discovery: { enabled: false } },
    management: { 'allow-remote': false, 'secret-key': managementKey, 'disable-control-panel': true, 'disable-auto-update-panel': true },
    access: { 'api-keys': [apiKey] }, oauth: { 'auth-dir': authDirectory, 'auth-auto-refresh-workers': 1 },
    routing: { retry: { 'request-retry': 0, 'max-retry-credentials': 1, 'max-retry-interval': 0 } },
    observability: { logs: { debug: false, 'logging-to-file': false, 'request-log': false, 'error-logs-max-files': 0 },
      usage: { 'usage-statistics-enabled': false } },
  }), { flag: 'wx', mode: 0o600 });
  } catch (error) { await removeDirectory(); throw phaseFailure(error, preparingPhase); }
  const child = spawn(deps.executable, ['-config', config, '-local-model'], {
    cwd: directory, shell: false, stdio: 'ignore', windowsHide: true,
    env: { HOME: directory, USERPROFILE: directory, XDG_CONFIG_HOME: directory, TMPDIR: directory,
      ...(process.platform === 'win32' ? {SystemRoot:process.env.SystemRoot, WINDIR:process.env.SystemRoot, TEMP:directory, TMP:directory} : {}),
      PATH: process.platform === 'win32' ? (process.env.SystemRoot ?? 'C:\\Windows') + '\\System32' : '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
  });
  let exited = false;
  let nativeExit: OAuthProxyLibraryError['nativeExit'];
  child.on('error', () => { lifetime.abort(); });
  const stopped = new Promise<void>(resolve => child.once('close', (code, signal) => {
    exited = true;
    nativeExit = {code:typeof code==='number'&&Number.isSafeInteger(code)&&code>=0&&code<=255?code:null,
      signal: ['SIGTRAP','SIGKILL','SIGTERM','SIGABRT','SIGSEGV','SIGBUS','SIGILL'].includes(signal??'')?signal as NonNullable<OAuthProxyLibraryError['nativeExit']>['signal']:null};
    lifetime.abort(); resolve();
  }));
  const close = () => closing ??= (async () => {
    active = false; if (timer) clearInterval(timer);
    // A refresh may rotate upstream tokens even after UI cancellation. Join the
    // same helper's transaction and persist it before ending its native custody.
    await refreshPending?.catch(() => undefined);
    lifetime.abort();
    await browserLogin?.close();
    if (callbackServer) { callbackServer.closeAllConnections(); await new Promise<void>(resolve => callbackServer!.close(() => resolve())); callbackServer = undefined; }
    deps.signal.removeEventListener('abort', abort);
    if (!exited) child.kill('SIGTERM');
    const kill = setTimeout(() => { if (!exited) child.kill('SIGKILL'); }, 2000);
    try {
      await stopped; await flushPending;
      if (!deps.signal.aborted || deps.assertCredentialOwner) await flush();
      if (!refreshUncertain) await removeDirectory();
    } finally { clearTimeout(kill); }
  })();
  const abort = () => { void close().catch(() => undefined); };
  deps.signal.addEventListener('abort', abort, { once: true }); if (deps.signal.aborted) abort();
  const request = async (route: string, management = false, init: RequestInit = {}, caller?: AbortSignal) => {
    await live();
    const controller = new AbortController(), stop = () => controller.abort();
    lifetime.signal.addEventListener('abort', stop, { once: true }); caller?.addEventListener('abort', stop, { once: true });
    // Pinned Codex refresh allows 3 x 30s plus 1s/2s retry waits. Its startup
    // scheduler may own the same auth lock first; allow both transactions to
    // settle rather than killing the helper at the ordinary 15s API deadline.
    const timeout = setTimeout(stop, route === '/v0/management/auth-files/refresh' ? 210000 : management || route === '/v1/models' ? 15000 : 300000);
    if (lifetime.signal.aborted || caller?.aborted) stop();
    const release = () => { controller.abort(); clearTimeout(timeout); lifetime.signal.removeEventListener('abort', stop); caller?.removeEventListener('abort', stop); };
    try {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, { ...init, redirect: 'error', signal: controller.signal,
        headers: { authorization: 'Bearer ' + (management ? managementKey : apiKey), 'content-type': 'application/json' } });
      return { response, release };
    } catch { release(); throw failure('transport'); }
  };
  const json = async (route: string, init?: RequestInit, management = true): Promise<Record<string, unknown>> => {
    const result = await request(management ? '/v0/management' + route : route, management, init);
    try {
      if (!result.response.ok) throw failure('http', result.response.status);
      if (Number(result.response.headers.get('content-length') ?? 0) > 1048576) throw failure('invalid-response');
      const reader = result.response.body?.getReader(); if (!reader) throw failure('invalid-response');
      const chunks: Buffer[] = []; let size = 0;
      try {
        for (;;) { const next = await reader.read(); if (next.done) break;
          size += next.value.byteLength; if (size > 1048576) throw failure('invalid-response'); chunks.push(Buffer.from(next.value)); }
        const bytes = Buffer.concat(chunks);
        try { const value = object(JSON.parse(bytes.toString('utf8'))); if (!value) throw failure('invalid-response'); return value; }
        catch { throw failure('invalid-response'); }
        finally { bytes.fill(0); }
      } finally { for (const bytes of chunks) bytes.fill(0); await reader.cancel().catch(() => undefined); }
    } finally { result.release(); await result.response.body?.cancel().catch(() => undefined); }
  };
  let grokCatalog: { expiresAt: number; ids: Set<string> } | undefined;
  let grokCatalogPending: Promise<Set<string>> | undefined;
  const grokAccountModels = (account: Record<string, unknown>): Promise<Set<string>> => {
    if (grokCatalog && grokCatalog.expiresAt > Date.now()) return Promise.resolve(grokCatalog.ids);
    return grokCatalogPending ??= (async () => {
      if (typeof account.auth_index !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(account.auth_index)) throw failure();
      // Same session-auth model-list endpoint used by the open-source Grok CLI.
      // The vendor helper resolves/refreshes $TOKEN$; bearer bytes stay inside it.
      const result = await json('/api-call', { method: 'POST', body: JSON.stringify({
        auth_index: account.auth_index, method: 'GET', url: 'https://cli-chat-proxy.grok.com/v1/models',
        header: { Authorization: 'Bearer $TOKEN$', 'X-XAI-Token-Auth': 'xai-grok-cli' },
      }) });
      if (result.status_code !== 200 || typeof result.body !== 'string' || result.body.length > 1048576) throw failure();
      const payload = object(JSON.parse(result.body));
      if (!payload || !Array.isArray(payload.data) || payload.data.length > 512) throw failure();
      const ids = new Set<string>();
      for (const value of payload.data) {
        const item = object(value), id = item?.model ?? item?.id;
        if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(id)) throw failure();
        ids.add(id);
      }
      await live(); grokCatalog = { expiresAt: Date.now() + 30000, ids };
      return ids;
    })().finally(() => { grokCatalogPending = undefined; });
  };
  let textModelDefinitions: Promise<Set<string>> | undefined;
  const supportedTextModels = () => textModelDefinitions ??= (async () => {
    const definitions = await json('/model-definitions/' + providers[deps.provider].channel);
    if (!Array.isArray(definitions.models) || definitions.models.length > 512) throw failure();
    const allowed = new Set<string>();
    for (const value of definitions.models) {
      const model = object(value);
      if (!model || typeof model.id !== 'string') throw failure();
      const inputs = model.supportedInputModalities, outputs = model.supportedOutputModalities;
      // Unknown modalities remain unavailable; generated media and speech models
      // cannot be used as the agent behind the Responses/Codex chat harness.
      if (Array.isArray(inputs) && inputs.some(value => typeof value === 'string' && value.toLowerCase() === 'text') &&
          Array.isArray(outputs) && outputs.length > 0 && outputs.every(value => typeof value === 'string' && value.toLowerCase() === 'text'))
        allowed.add(model.id);
    }
    return allowed;
  })();
  const models = async (): Promise<OAuthProxyAccountView> => {
    await live(); await flush();
    const data = await json('/auth-files');
    if (!Array.isArray(data.files) || data.files.length > 1) throw failure();
    if (!data.files.length) return { provider: deps.provider, status: 'sign-in-required', models: [] };
    const account = object(data.files[0]);
    if (!account || account.provider !== providers[deps.provider].channel || typeof account.name !== 'string' ||
        !/^[^/\\\x00-\x1f]{1,250}\.json$/.test(account.name)) throw failure();
    if (account.status === 'error' && typeof account.status_message === 'string' &&
        /invalid[_ -]grant|refresh[_ -]token[_ -](?:expired|revoked)/i.test(account.status_message))
      return { provider: deps.provider, status: 'sign-in-required', models: [] };
    if (account.disabled !== false || account.unavailable !== false || account.status !== 'active')
      return { provider: deps.provider, status: 'unavailable', models: [] };
    if (deps.provider === 'antigravity') {
      const credential = await privateCredential();
      try {
        const auth = credential && object(JSON.parse(credential.toString('utf8')));
        if (!auth || typeof auth.project_id !== 'string' || !auth.project_id.trim() || auth.project_id.length > 256 || /[\x00-\x1f\x7f]/.test(auth.project_id))
          return { provider: deps.provider, status: 'unavailable', models: [], issue: 'provider-setup-required' };
      } finally { credential?.fill(0); }
    }
    const catalog = await json('/auth-files/models?' + new URLSearchParams({ name: account.name }));
    if (!Array.isArray(catalog.models) || catalog.models.length > 512) throw failure();
    const registered = new Map<string, unknown>();
    for (const value of catalog.models) {
      const model = object(value);
      if (!model || typeof model.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model.id) || registered.has(model.id)) throw failure();
      registered.set(model.id, model.display_name);
    }
    // This helper has exactly one protected account. Its standard Models API
    // reports currently offered routes; intersect with that account's registry
    // so a global/plugin route cannot become an account entitlement.
    const offered = await json('/v1/models', undefined, false);
    if (!Array.isArray(offered.data) || offered.data.length > 512) throw failure();
    const allowed = ['grok', 'muse', 'antigravity', 'claude'].includes(deps.provider) ? await supportedTextModels() : null;
    const accountModels = deps.provider === 'grok' ? await grokAccountModels(account) : null;
    const seen = new Set<string>();
    const values = offered.data.map(value => {
      const item = object(value);
      if (!item || typeof item.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(item.id) || seen.has(item.id)) throw failure();
      seen.add(item.id);
      const label = item.display_name ?? item.name ?? registered.get(item.id);
      const name = typeof label === 'string' && label.trim() && label.length <= 200 ? label : item.id;
      return { id: item.id, name };
    }).filter(model => registered.has(model.id) && (!allowed || allowed.has(model.id)) && (!accountModels || accountModels.has(model.id)));
    await live();
    // Rank only models admitted by this protected account and live provider routes.
    const defaultModel = accountModelDefault(deps.provider, values);
    return { provider: deps.provider, status: 'connected', models: values, defaultModel };
  };
  try {
    const startupDeadline = Date.now() + 15000;
    for (let i = 0; ; i++) {
      await live();
      try { await json('/auth-files'); break; }
      catch (error) { if (Date.now() >= startupDeadline || i >= 60 || exited) throw phaseFailure(error,'start'); await new Promise(resolve => setTimeout(resolve, 250)); }
    }
    let checking = false;
    timer = setInterval(() => {
      if (checking) return; checking = true;
      void (async () => { await live(); await flush(); })().catch(abort).finally(() => { checking = false; });
    }, 1000);
    return {
      models,
      /** Native composition only. Provider secrets never enter a renderer or RPC. */
      async readInferenceCredential(): Promise<Buffer> {
        await live(); await (deps.assertCredentialOwner ?? deps.assertOwner)(); await flush();
        const bytes = await privateCredential();
        if (!bytes) throw failure();
        try {
          await live(); await (deps.assertCredentialOwner ?? deps.assertOwner)();
          const auth = JSON.parse(bytes.toString('utf8'));
          assertAccountIdentity(auth);
          const result = Buffer.from(JSON.stringify({kind:'aglit-oauth-library-credential-v1',provider:deps.provider,auth}));
          parseOAuthProxyCredential(result,deps.provider);
          return result;
        } finally { bytes.fill(0); }
      },
      async beginDeviceLogin() {
        await live();
        if (deps.provider !== 'muse' || loginPending || loginState || browserLogin) throw failure();
        loginPending = true;
        try {
          if ((await models()).status !== 'sign-in-required') throw failure();
          const authorization = parseMuseDeviceAuthorization(await json('/meta-auth-url'));
          oauthAuthorized = true; loginState = authorization.state;
          return authorization;
        } finally { loginPending = false; }
      },
      refreshCredential() {
        return refreshPending ??= (async () => {
          await live();
          const data = await json('/auth-files');
          if (!Array.isArray(data.files) || data.files.length !== 1) throw failure('invalid-response');
          const account = object(data.files[0]);
          if (!account || account.provider !== providers[deps.provider].channel || typeof account.name !== 'string' ||
              !/^[^/\\\x00-\x1f]{1,250}\.json$/.test(account.name)) throw failure('invalid-response');
          // Pinned 8.0.39 ForceRefreshAuth is synchronous and commits the token
          // file before returning. Do not race its background refresh scheduler.
          const result = await json('/auth-files/refresh', { method: 'POST', body: JSON.stringify({name: account.name}) });
          if (result.ok !== true) throw failure('invalid-response');
          await flush();
        })().catch(error => {
          if (error instanceof OAuthProxyLibraryError && error.reason === 'transport') refreshUncertain = true;
          throw phaseFailure(error, 'refresh');
        }).finally(() => { refreshPending = undefined; });
      },
      persistRefresh: async () => { await live(); await flush(); },
      async beginLogin() {
        if (customerOAuthDeviceOnlyProviders.some(provider => provider === deps.provider) || loginPending || loginState || browserLogin) throw failure();
        loginPending = true;
        try {
          if ((await models()).status !== 'sign-in-required') throw failure();
          oauthAuthorized = true;
          if (deps.provider === 'grok') {
            browserLogin = await startGrokBrowserOAuth({ signal: lifetime.signal, assertOwner: live,
              async persistCredential(bytes) {
                await live();
                const uploaded = await json('/auth-files?name=account.json', { method: 'POST', body: new Uint8Array(bytes) });
                if (uploaded.status !== 'ok') throw failure();
                await flush();
              },
            });
            return { url: browserLogin.url };
          }
          const result = await json('/' + providers[deps.provider].route + (['claude', 'codex', 'antigravity'].includes(deps.provider) ? '?is_webui=false' : '?is_webui=true'));
          if (typeof result.state !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(result.state) || typeof result.url !== 'string') throw failure();
          // Customer sign-in is browser OAuth only; never surface a device code.
          if (result.user_code !== undefined) throw failure();
          const url = new URL(result.url);
          if (url.protocol !== 'https:' || url.username || url.password || url.port ||
              !(providers[deps.provider].hosts as readonly string[]).includes(url.hostname)) throw failure();
          if (deps.provider === 'codex' && (url.pathname !== '/oauth/authorize' ||
              url.searchParams.get('response_type') !== 'code' || url.searchParams.get('state') !== result.state ||
              url.searchParams.get('code_challenge_method') !== 'S256' ||
              !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('code_challenge') ?? ''))) throw failure();
          loginState = result.state;
          if (deps.provider === 'codex' || deps.provider === 'antigravity') {
            // Keep the registered browser redirect on loopback. The pinned
            // helper's web-UI forwarder otherwise listens on every interface.
            const port = deps.provider === 'codex' ? 1455 : 51121;
            const callbackPath = deps.provider === 'codex' ? '/auth/callback' : '/oauth-callback';
            if (url.searchParams.get('response_type') !== 'code' || url.searchParams.get('state') !== loginState ||
                url.searchParams.get('redirect_uri') !== `http://localhost:${port}${callbackPath}`) throw failure();
            let submitted = false;
            callbackServer = createServer((request, response) => {
              response.setHeader('cache-control', 'no-store');
              response.setHeader('referrer-policy', 'no-referrer');
              response.setHeader('content-type', 'text/plain; charset=utf-8');
              const send = (status: number, message: string) => { if (!response.destroyed && !response.writableEnded) { response.writeHead(status); response.end(message); } };
              let callback: URL;
              try { callback = new URL(request.url ?? '/', `http://localhost:${port}`); }
              catch { send(400, 'Invalid OAuth callback'); return; }
              const code = callback.searchParams.get('code'), error = callback.searchParams.get('error');
              if (!active || request.method !== 'GET' || callback.pathname !== callbackPath ||
                  (request.url?.length ?? 0) > 16384 || ![`localhost:${port}`, `127.0.0.1:${port}`].includes(request.headers.host ?? '') ||
                  !loginState || callback.searchParams.getAll('state').length !== 1 || callback.searchParams.get('state') !== loginState ||
                  callback.searchParams.getAll('code').length > 1 || callback.searchParams.getAll('error').length > 1 ||
                  Boolean(code) === Boolean(error)) {
                send(400, 'Invalid OAuth callback'); return;
              }
              if (submitted) { send(409, 'This callback has already been received. Return to Aglit.'); return; }
              submitted = true;
              void (async () => {
                const result = await json('/oauth-callback', { method: 'POST', body: JSON.stringify({
                  provider: deps.provider, state: loginState, ...(code ? { code } : { error }),
                }) });
                if (result.status !== 'ok') throw failure();
                send(200, error ? 'Sign-in was cancelled. Return to Aglit to try again.' : 'Sign-in received. You can return to Aglit.');
              })().catch(() => send(400, 'This sign-in could not be completed. Return to Aglit to try again.'));
            });
            await new Promise<void>((resolve, reject) => {
              callbackServer!.once('error', reject);
              callbackServer!.listen(port, '127.0.0.1', resolve);
            });
          }
          if (deps.provider === 'claude') {
            // Upstream's web-UI forwarder binds every interface. Own only the
            // fixed loopback redirect registered by Claude's OAuth client.
            if (url.searchParams.get('redirect_uri') !== 'http://localhost:54545/callback') throw failure();
            callbackServer = createServer((request, response) => {
              response.setHeader('cache-control', 'no-store');
              response.setHeader('referrer-policy', 'no-referrer');
              let callback: URL;
              try { callback = new URL(request.url ?? '/', 'http://localhost:54545'); }
              catch { response.writeHead(400); response.end('Invalid OAuth callback'); return; }
              if (!active || request.method !== 'GET' || callback.pathname !== '/callback' ||
                  (request.url?.length ?? 0) > 16384 || !['localhost:54545', '127.0.0.1:54545'].includes(request.headers.host ?? '') ||
                  !loginState || callback.searchParams.get('state') !== loginState ||
                  !(callback.searchParams.get('code') || callback.searchParams.get('error'))) {
                response.writeHead(400); response.end('Invalid OAuth callback'); return;
              }
              const target = new URL('/anthropic/callback', 'http://127.0.0.1:' + port);
              for (const key of ['code', 'state', 'error']) {
                const value = callback.searchParams.get(key); if (value) target.searchParams.set(key, value);
              }
              response.writeHead(302, { location: target.toString() }); response.end();
            });
            await new Promise<void>((resolve, reject) => {
              callbackServer!.once('error', reject);
              callbackServer!.listen(54545, '127.0.0.1', resolve);
            });
          }
          return { url: url.toString() };
        } finally { loginPending = false; }
      },
      async loginStatus(): Promise<'waiting' | 'connected' | 'failed'> {
        if (browserLogin) {
          await live(); const status = browserLogin.status();
          if (status === 'connected') await flush();
          return status;
        }
        if (!loginState) throw failure();
        const result = await json('/get-auth-status?' + new URLSearchParams({ state: loginState }));
        if (result.status === 'wait') return 'waiting';
        if (result.status !== 'ok') { loginState = undefined; return 'failed'; }
        await flush(); loginState = undefined;
        return 'connected'; // OAuth completed; models() separately checks account readiness.
      },
      async completeLoginCode(code:string){
        await live();if(deps.provider!=='grok'||!browserLogin)throw failure();
        await browserLogin.completeCode(code);await flush();
      },
      async dispatch(body: Buffer, signal?: AbortSignal) {
        if (!Buffer.isBuffer(body) || body.length > 4 * 1048576) throw failure();
        const payload = object(JSON.parse(body.toString('utf8')));
        if (!payload) throw failure();
        const model = payload.model, account = await models();
        if (account.status !== 'connected' || !account.models.some(value => value.id === model)) throw failure();
        if (payload.tools !== undefined) {
          let toolCount = 0;
          const normalizeTools = (tools: unknown, depth = 0): unknown[] => {
            if (!Array.isArray(tools) || tools.length > 512 || depth > 8) throw failure();
            return tools.map(tool => {
              if (++toolCount > 512) throw failure();
              const value = object(tool);
              if (value?.type === 'function') return { ...value, parameters: objectToolParameters(value.parameters) };
              // Codex groups MCP functions in Responses namespaces. Their
              // parameters need the same projection as top-level functions.
              if (value?.type === 'namespace') return { ...value, tools: normalizeTools(value.tools, depth + 1) };
              return tool;
            });
          };
          payload.tools = normalizeTools(payload.tools);
        }
        const forwarded = Buffer.from(JSON.stringify(payload));
        if (forwarded.length > 4 * 1048576) { forwarded.fill(0); throw failure(); }
        let result: Awaited<ReturnType<typeof request>>;
        try { result = await request('/v1/responses', false, { method: 'POST', body: new Uint8Array(forwarded) }, signal); }
        finally { forwarded.fill(0); }
        return { response: result.response, release: async () => { result.release(); await flush(); } };
      },
      close,
    };
  } catch (error) {
    const diagnostic=phaseFailure(error,'start');
    if(exited&&nativeExit)diagnostic.nativeExit=nativeExit;
    await close().catch(() => undefined); throw diagnostic;
  }
}
