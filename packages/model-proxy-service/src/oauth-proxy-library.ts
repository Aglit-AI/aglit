import {parseMacStoreEngineEvent} from '../../host-setup-shared/src/contracts/customer-mac-store-engine';
import { accountModelDefault } from '../../host-setup-shared/src/contracts/account-model-default';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createServer, type Server } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { oauthProxyLibraryRelease, checkOAuthProxyExecutable } from '../../host-setup-shared/src/contracts/oauth-proxy-release.cjs';
export { oauthProxyLibraryRelease };

export type OAuthProxyProvider = 'codex' | 'grok' | 'muse' | 'antigravity' | 'claude';
export type OAuthProxyAccountView = {
  provider: OAuthProxyProvider;
  status: 'sign-in-required' | 'connected' | 'unavailable';
  models: { id: string; name: string }[];
  issue?: 'provider-setup-required';
  defaultModel?: string | null;
};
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
const failure = () => new Error('OAuth provider connection unavailable');
const stamp = (s: fs.Stats) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs, s.uid, s.mode, s.nlink].join(':');

/** Function inputs are objects. Carry that root constraint into composition
 * branches for providers which inspect each branch without its parent schema.
 * Preserve every action alternative and the backend's authoritative validation.
 */
function objectToolParameters(schema: unknown, depth = 0): unknown {
  const value = object(schema);
  if (!value || depth > 32) throw failure();
  const result: Record<string, unknown> = { ...value, ...(value.type === undefined ? { type: 'object' } : {}) };
  for (const key of ['oneOf', 'anyOf', 'allOf']) {
    if (value[key] === undefined) continue;
    if (!Array.isArray(value[key]) || value[key].length > 512) throw failure();
    result[key] = value[key].map(branch => objectToolParameters(branch, depth + 1));
  }
  if (depth === 0) {
    const constraints = Array.isArray(result.allOf) ? [...result.allOf] : [];
    const union = result.oneOf ?? result.anyOf;
    if (Array.isArray(union) && union.length && union.every(branch =>
      object(branch)?.additionalProperties === false && object(object(branch)?.properties))) {
      const declared = object(result.properties) ?? {}, alternatives = new Map<string, unknown[]>();
      for (const branch of union) for (const [name, property] of Object.entries(object(branch)!.properties as Record<string, unknown>)) {
        const values = alternatives.get(name) ?? [];
        if (!values.some(value => JSON.stringify(value) === JSON.stringify(property))) values.push(property);
        alternatives.set(name, values);
      }
      // Some providers expose only root properties to their model. Keep the
      // original action union as a constraint, and also describe its fields.
      const properties: Record<string, unknown> = { ...declared };
      for (const [name, values] of alternatives) if (!Object.hasOwn(properties, name)) {
        properties[name] = values.length === 1 ? values[0] : values.every(value => typeof object(value)?.const === 'string')
          ? { type: 'string', enum: values.map(value => object(value)!.const) } : { anyOf: values };
      }
      if (result.additionalProperties === false && Object.keys(properties).some(name => !Object.hasOwn(declared, name)))
        constraints.push({ properties: declared, additionalProperties: false });
      result.properties = properties;
      const common = Array.isArray(object(union[0])?.required) ? (object(union[0])!.required as unknown[])
        .filter(name => union.every(branch => Array.isArray(object(branch)?.required) && (object(branch)!.required as unknown[]).includes(name))) : [];
      if (common.length) result.required = [...new Set([...(Array.isArray(result.required) ? result.required : []), ...common])];
    }
    for (const key of ['oneOf', 'anyOf']) {
      if (result[key] === undefined) continue;
      constraints.push({ [key]: result[key] }); delete result[key];
    }
    if (constraints.length) result.allOf = constraints;
  }
  return result;
}

/** Native capability only. One helper/profile per protected account. The caller
 * binds its actual owner, encrypted vault and (for inference) guest session grant.
 * Neither executable/profile paths nor credential bytes are renderer inputs. */
export async function startOAuthProxyLibrary(deps: {
  provider: OAuthProxyProvider; executable: string; profileRoot: string; signal: AbortSignal;
  assertOwner(): Promise<unknown>;
  persistCredential(bytes: Buffer): Promise<void>;
  credential?: Buffer;
  /** Native customer composition only; existing refresh/inference paths omit it. */
  codexLoginMode?: 'device';
}) {
  await deps.assertOwner(); deps.signal.throwIfAborted();
  if (!Object.hasOwn(providers, deps.provider) ||
      (deps.codexLoginMode !== undefined && (deps.codexLoginMode !== 'device' || deps.provider !== 'codex' || deps.credential !== undefined))) throw failure();
  const deviceLogin = deps.codexLoginMode === 'device';
  const expected = oauthProxyLibraryRelease.executableSha256[`${process.platform}-${process.arch}`];
  if (!expected || !path.isAbsolute(deps.executable) || !path.isAbsolute(deps.profileRoot)) throw failure();
  const executable = fs.lstatSync(deps.executable), root = fs.lstatSync(deps.profileRoot);
  if (!executable.isFile() || executable.isSymbolicLink() || executable.size > 256 * 1024 * 1024 ||
      !(executable.mode & 0o111) || (executable.mode & 0o022) ||
      ![0, process.getuid?.()].includes(executable.uid) || fs.realpathSync(deps.executable) !== deps.executable ||
      !root.isDirectory() || root.isSymbolicLink() || root.uid !== process.getuid?.() || (root.mode & 0o077) ||
      fs.realpathSync(deps.profileRoot) !== deps.profileRoot ||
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
      '-R', oauthProxyLibraryRelease.macPublisherRequirement, deps.executable],
    { signal: deps.signal, timeout: 30000, maxBuffer: 4096 }, error => error ? reject(failure()) : resolve()));
  }
  await deps.assertOwner(); deps.signal.throwIfAborted();
  if (stamp(fs.lstatSync(deps.executable)) !== stamp(executable)) throw failure();
  const directory = fs.mkdtempSync(path.join(deps.profileRoot, 'oauth-library-'));
  const directoryStamp = fs.lstatSync(directory);
  const removeDirectory = () => {
    let current: fs.Stats;
    try { current = fs.lstatSync(directory); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    if (current.dev !== directoryStamp.dev || current.ino !== directoryStamp.ino ||
        current.isSymbolicLink() || current.uid !== process.getuid?.() || (current.mode & 0o077)) throw failure();
    fs.rmSync(directory, { recursive: true });
  };
  const authDirectory = path.join(directory, 'auth'); fs.mkdirSync(authDirectory, { mode: 0o700 });
  const lifetime = new AbortController();
  const apiKey = randomBytes(32).toString('hex'), managementKey = randomBytes(32).toString('hex');
  let callbackServer: Server | undefined;
  let active = true, closing: Promise<void> | undefined, loginState: string | undefined;
  let oauthAuthorized = false, loginPending = false;
  let persisted: string | undefined, flushPending: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const live = async () => {
    if (!active || lifetime.signal.aborted || deps.signal.aborted) throw failure();
    await deps.assertOwner();
    if (!active || lifetime.signal.aborted || deps.signal.aborted) throw failure();
    for (const directory of [deps.profileRoot, authDirectory]) {
      const s = fs.lstatSync(directory);
      if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid?.() || (s.mode & 0o077) ||
          fs.realpathSync(directory) !== directory) throw failure();
    }
  };
  const privateCredential = (): Buffer | null => {
    const parent = fs.lstatSync(authDirectory);
    if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid?.() ||
        (parent.mode & 0o077) || fs.realpathSync(authDirectory) !== authDirectory) throw failure();
    const entries = fs.readdirSync(authDirectory).filter(name => name.endsWith('.json'));
    if (!entries.length) return null;
    if (entries.length !== 1) throw failure();
    const file = path.join(authDirectory, entries[0]), fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      let before = fs.fstatSync(fd);
      if (!before.isFile() || before.nlink !== 1 || before.uid !== process.getuid?.() || (before.mode & 0o022) ||
          before.size < 1 || before.size > 1048576 || fs.realpathSync(file) !== file) throw failure();
      // Some vendor OAuth writers use 0644 inside this private 0700 profile.
      // Tighten only the verified, unlinked native account file before reading.
      if (stamp(fs.lstatSync(file)) !== stamp(before)) throw failure();
      if (before.mode & 0o077) { fs.fchmodSync(fd, 0o600); before = fs.fstatSync(fd); }
      const bytes = fs.readFileSync(fd);
      try {
        if (stamp(fs.fstatSync(fd)) !== stamp(before) || stamp(fs.lstatSync(file)) !== stamp(before) ||
            object(JSON.parse(bytes.toString('utf8')))?.type !== providers[deps.provider].channel) throw failure();
        return bytes;
      } catch { bytes.fill(0); throw failure(); }
    } finally { fs.closeSync(fd); }
  };
  const flush = (): Promise<void> => flushPending ??= (async () => {
    await deps.assertOwner();
    const bytes = privateCredential();
    if (!bytes) return;
    try {
      if (!oauthAuthorized) throw failure();
      const fingerprint = hash(bytes);
      if (fingerprint !== persisted) {
        const sealedInput = Buffer.from(JSON.stringify({ kind: 'aglit-oauth-library-credential-v1',
          provider: deps.provider, auth: JSON.parse(bytes.toString('utf8')) }));
        try { await deps.persistCredential(sealedInput); persisted = fingerprint; }
        finally { sealedInput.fill(0); }
      }
    } finally { bytes.fill(0); }
  })().finally(() => { flushPending = undefined; });
  let port: number;
  const config = path.join(directory, 'config.json');
  try {
  if (deps.credential) {
    if (!deps.credential.length || deps.credential.length > 1048576) throw failure();
    const envelope = object(JSON.parse(deps.credential.toString('utf8')));
    if (!envelope || Object.keys(envelope).sort().join(',') !== 'auth,kind,provider' ||
        envelope.kind !== 'aglit-oauth-library-credential-v1' || envelope.provider !== deps.provider ||
        object(envelope.auth)?.type !== providers[deps.provider].channel) throw failure();
    const bytes = Buffer.from(JSON.stringify(envelope.auth));
    try {
      fs.writeFileSync(path.join(authDirectory, 'account.json'), bytes, { flag: 'wx', mode: 0o600 });
      persisted = hash(bytes); oauthAuthorized = true;
    } finally { bytes.fill(0); }
  }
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
  } catch { removeDirectory(); throw failure(); }
  const childEnvironment = { HOME: directory, USERPROFILE: directory, XDG_CONFIG_HOME: directory, TMPDIR: directory,
    PATH: process.platform === 'win32' ? (process.env.SystemRoot ?? 'C:\\Windows') + '\\System32' : '/usr/bin:/bin', LANG: 'en_US.UTF-8' };
  let child: ReturnType<typeof spawn> | undefined, exited = true, stopped: Promise<void> = Promise.resolve();
  let deviceChild: ReturnType<typeof spawn> | undefined, deviceExited = true, deviceExitCode: number | null = null;
  let deviceStopped: Promise<void> = Promise.resolve(), deviceReady = false, deviceFailed = false;
  let deviceFinishing: Promise<boolean> | undefined, deviceDeadline: ReturnType<typeof setTimeout> | undefined;
  let deviceForceKill: ReturnType<typeof setTimeout> | undefined;
  const startServer = () => {
    if (!active || lifetime.signal.aborted || deps.signal.aborted || !exited || !deviceExited) throw failure();
    child = spawn(deps.executable, ['-config', config, '-local-model'], {
      cwd: directory, shell: false, stdio: 'ignore', env: childEnvironment,
    });
    exited = false;
    child.on('error', () => { lifetime.abort(); });
    stopped = new Promise<void>(resolve => child!.once('close', () => { exited = true; lifetime.abort(); resolve(); }));
  };
  if (!deviceLogin) startServer();
  const beginDeviceLogin = (): Promise<{url:string;userCode:string}> => new Promise((resolve, reject) => {
    if (!deviceLogin || deviceChild || !exited || !active || deps.signal.aborted) { reject(failure()); return; }
    let pending = Buffer.alloc(0), total = 0, url: string | undefined, userCode: string | undefined, reported = false;
    const fail = () => {
      deviceFailed = true; pending.fill(0); pending = Buffer.alloc(0); reject(failure());
      if (!deviceExited) {
        deviceChild?.kill('SIGTERM');
        deviceForceKill ??= setTimeout(() => { if (!deviceExited) deviceChild?.kill('SIGKILL'); }, 2000);
      }
    };
    const line = (bytes: Buffer) => {
      let text: string;
      try { text = new TextDecoder('utf-8', {fatal:true}).decode(bytes).replace(/\r$/, ''); } catch { fail(); return; }
      if (text.startsWith('Codex device URL: ')) {
        if (url || text !== 'Codex device URL: https://auth.openai.com/codex/device') { fail(); return; }
        url = 'https://auth.openai.com/codex/device';
      } else if (text.startsWith('Codex device code: ')) {
        const code = text.slice('Codex device code: '.length);
        if (userCode || !/^[A-Z0-9][A-Z0-9-]{3,31}$/.test(code)) { fail(); return; }
        userCode = code;
      }
      // Unrecognized vendor output is discarded, never logged or returned.
      if (url && userCode && !reported && !deviceFailed) {
        reported = true;
        void live().then(() => resolve({url:url!,userCode:userCode!})).catch(fail);
      }
    };
    deviceChild = spawn(deps.executable, ['-config', config, '-codex-device-login', '-no-browser', '-local-model'], {
      cwd: directory, shell: false, stdio: ['ignore','pipe','ignore'], env: childEnvironment,
    });
    deviceExited = false;
    deviceDeadline = setTimeout(fail, 15 * 60 * 1000);
    deviceChild.stdout!.on('data', (chunk: Buffer) => {
      if (deviceFailed) { chunk.fill(0); return; }
      total += chunk.length;
      if (total > 65536) { chunk.fill(0); fail(); return; }
      const next = Buffer.concat([pending,chunk]); pending.fill(0); chunk.fill(0); pending = next;
      for (;;) {
        const at = pending.indexOf(10);
        if (at < 0) { if (pending.length > 4096) fail(); break; }
        if (at > 4096) { fail(); break; }
        line(pending.subarray(0,at));
        if (deviceFailed) break;
        const remaining = Buffer.from(pending.subarray(at+1)); pending.fill(0); pending = remaining;
      }
    });
    deviceChild.once('error', fail);
    deviceStopped = new Promise<void>(done => deviceChild!.once('close', code => {
      deviceExited = true; deviceExitCode = code;
      if (deviceDeadline) clearTimeout(deviceDeadline);
      if (deviceForceKill) clearTimeout(deviceForceKill);
      if (pending.length && !deviceFailed) line(pending);
      pending.fill(0); pending = Buffer.alloc(0);
      if (code !== 0 || !reported) fail();
      done();
    }));
  });
  const close = () => closing ??= (async () => {
    active = false; lifetime.abort(); if (timer) clearInterval(timer);
    if (callbackServer) { callbackServer.closeAllConnections(); await new Promise<void>(resolve => callbackServer!.close(() => resolve())); callbackServer = undefined; }
    deps.signal.removeEventListener('abort', abort);
    if (deviceDeadline) clearTimeout(deviceDeadline);
    if (!exited) child?.kill('SIGTERM');
    if (!deviceExited) deviceChild?.kill('SIGTERM');
    const kill = setTimeout(() => { if (!exited) child?.kill('SIGKILL'); if (!deviceExited) deviceChild?.kill('SIGKILL'); }, 2000);
    try { await Promise.all([stopped,deviceStopped]); await deviceFinishing; await flushPending; if (!deps.signal.aborted && (!deviceLogin || deviceReady)) await flush(); }
    finally { clearTimeout(kill); if (deviceForceKill) clearTimeout(deviceForceKill); removeDirectory(); }
  })();
  const abort = () => { void close().catch(() => undefined); };
  deps.signal.addEventListener('abort', abort, { once: true }); if (deps.signal.aborted) abort();
  const request = async (route: string, management = false, init: RequestInit = {}, caller?: AbortSignal) => {
    await live();
    const controller = new AbortController(), stop = () => controller.abort();
    lifetime.signal.addEventListener('abort', stop, { once: true }); caller?.addEventListener('abort', stop, { once: true });
    const timeout = setTimeout(stop, management || route === '/v1/models' ? 15000 : 300000);
    if (lifetime.signal.aborted || caller?.aborted) stop();
    const release = () => { controller.abort(); clearTimeout(timeout); lifetime.signal.removeEventListener('abort', stop); caller?.removeEventListener('abort', stop); };
    try {
      const response = await fetch(`http://127.0.0.1:${port}${route}`, { ...init, redirect: 'error', signal: controller.signal,
        headers: { authorization: 'Bearer ' + (management ? managementKey : apiKey), 'content-type': 'application/json' } });
      return { response, release };
    } catch { release(); throw failure(); }
  };
  const json = async (route: string, init?: RequestInit, management = true): Promise<Record<string, unknown>> => {
    const result = await request(management ? '/v0/management' + route : route, management, init);
    try {
      if (!result.response.ok || Number(result.response.headers.get('content-length') ?? 0) > 1048576) throw failure();
      const reader = result.response.body?.getReader(); if (!reader) throw failure();
      const chunks: Buffer[] = []; let size = 0;
      try {
        for (;;) { const next = await reader.read(); if (next.done) break;
          size += next.value.byteLength; if (size > 1048576) throw failure(); chunks.push(Buffer.from(next.value)); }
        const bytes = Buffer.concat(chunks);
        try { const value = object(JSON.parse(bytes.toString('utf8'))); if (!value) throw failure(); return value; }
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
    if (deviceLogin && !deviceReady) { await live(); return {provider:deps.provider,status:'sign-in-required' as const,models:[]}; }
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
      const credential = privateCredential();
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
  const waitForServer = async () => {
    const startupDeadline = Date.now() + 15000;
    for (let i = 0; ; i++) {
      await live();
      try { await json('/auth-files'); break; }
      catch { if (Date.now() >= startupDeadline || i >= 60 || exited) throw failure(); await new Promise(resolve => setTimeout(resolve, 250)); }
    }
  };
  const finishDeviceLogin = () => deviceFinishing ??= (async () => {
    try {
      if (!deviceLogin || !deviceExited || deviceExitCode !== 0 || deviceFailed) return false;
      await live();
      const credential = privateCredential();
      if (!credential) throw failure();
      credential.fill(0); oauthAuthorized = true;
      await flush(); await live();
      startServer(); await waitForServer();
      deviceReady = true; return true;
    } catch { deviceFailed = true; return false; }
  })();
  try {
    if (!deviceLogin) await waitForServer();
    let checking = false;
    timer = setInterval(() => {
      if (checking || deviceLogin && !deviceReady) return; checking = true;
      void (async () => { await live(); await flush(); })().catch(abort).finally(() => { checking = false; });
    }, 1000);
    return {
      models,
      persistRefresh: async () => { await live(); await flush(); },
      async beginLogin() {
        if (loginPending || loginState) throw failure();
        loginPending = true;
        try {
          if ((await models()).status !== 'sign-in-required') throw failure();
          if (deviceLogin) return await beginDeviceLogin();
          oauthAuthorized = true;
          const result = await json('/' + providers[deps.provider].route + (deps.provider === 'claude' ? '?is_webui=false' : '?is_webui=true'));
          if (typeof result.state !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(result.state) || typeof result.url !== 'string') throw failure();
          const url = new URL(result.url);
          if (url.protocol !== 'https:' || url.username || url.password || url.port ||
              !(providers[deps.provider].hosts as readonly string[]).includes(url.hostname)) throw failure();
          loginState = result.state;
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
          return { url: url.toString(), ...(typeof result.user_code === 'string' && /^[A-Z0-9-]{1,32}$/i.test(result.user_code) ? { userCode: result.user_code } : {}) };
        } finally { loginPending = false; }
      },
      async loginStatus(): Promise<'waiting' | 'connected' | 'failed'> {
        if (deviceLogin) {
          await live();
          if (deviceFailed || !deviceChild) return 'failed';
          if (!deviceExited) return 'waiting';
          return await finishDeviceLogin() ? 'connected' : 'failed';
        }
        if (!loginState) throw failure();
        const result = await json('/get-auth-status?' + new URLSearchParams({ state: loginState }));
        if (result.status === 'wait') return 'waiting';
        if (result.status !== 'ok') { loginState = undefined; return 'failed'; }
        await flush(); loginState = undefined;
        return 'connected'; // OAuth completed; models() separately checks account readiness.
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
  } catch { await close().catch(() => undefined); throw failure(); }
}
