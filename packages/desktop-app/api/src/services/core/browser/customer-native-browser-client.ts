import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { readCustomerGuestLocalOwner } from '../../user/customer-guest-local-owner';
import { CustomerWindowsInferenceCustody } from '../../../../../electron/customer-windows-inference-custody';
import { customerGuestBrowserHealthPath } from '../../../../../electron/customer-guest-service-contract';

type PrivateConnection = { baseUrl: string; token: string; connectionId: string } &
  ({ version: 1 } | { version: 2; purpose: 'inference' | 'browser-only' });
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const session = /^[A-Za-z0-9._-]{1,128}$/;
/** A local observation deadline denies the action without revoking its held REPL. */
export class CustomerWindowsBrowserReadinessTimeout extends Error {
  constructor() { super('Windows browser job readiness observation timed out'); this.name = 'CustomerWindowsBrowserReadinessTimeout'; }
}
export interface CustomerNativeBrowserClient {
  readonly proxyBaseUrl: string;
  assertLive(): Promise<void>;
  headers(affinityId: string): Readonly<{ authorization: string; 'x-aglit-session-id': string; 'x-aglit-guest-session-id': string }>;
}
export interface CustomerWindowsNativeBrowserRequest {
  profile: string; sessionId: string; signal: AbortSignal;
  assertGuestSession(): Promise<void>;
}
export interface CustomerWindowsNativeBrowserRegistration {
  /** Native Windows worker custody validates its SID/hardware/enrollment and real SDK session. */
  assertGuestSession(request: Omit<CustomerWindowsNativeBrowserRequest, 'assertGuestSession'>): Promise<void>;
  resolveBrowserClient(request: CustomerWindowsNativeBrowserRequest): Promise<CustomerNativeBrowserClient>;
}
let windowsBrowserRegistration: CustomerWindowsNativeBrowserRegistration | undefined;
async function boundedPrivateJson(response: Response) {
  if (!response.ok || !response.body) throw new Error('Private guest response unavailable');
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  try { while (true) { const item = await reader.read(); if (item.done) break; length += item.value.length;
    if (length > 4096) throw new Error('Bounded private guest response required'); chunks.push(item.value); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('Closed private guest response required'); }
  } finally { await reader.cancel().catch(() => undefined); for (const bytes of chunks) bytes.fill(0); }
}
/** Generation-local client only. The installed native broker retains inference
 * ownership; this reader authenticates the original SID/VM/protected profile,
 * private connection and actual current guest SDK session independently. */
async function windowsPrivateBroker(profile: string, sessionId: string, signal: AbortSignal) {
  const owner = readCustomerGuestLocalOwner();
  if (!owner || owner.kind !== 'customer-windows-local-guest-owner-v1' || !session.test(sessionId) || signal.aborted ||
      ['AGLIT_MANAGED_DEVICE', 'AGLIT_MANAGED_RUNTIME'].some(k => process.env[k] === '1') || process.env.AGLIT_MANAGED_DEVICE_ID)
    throw new Error('Original native Windows guest required');
  const custody = new CustomerWindowsInferenceCustody(profile, owner);
  const privateJson = (file: string) => { const bytes = custody.read(file, 16384); try { return JSON.parse(bytes.toString('utf8')); }
    catch { throw new Error('Closed protected Windows guest record required'); } finally { bytes.fill(0); } };
  const assertOwner = () => { if (signal.aborted) throw new Error('Windows guest browser revoked'); custody.assertOwner(); custody.prove(profile, true); };
  const read = (): PrivateConnection => { assertOwner(); const value = privateJson(path.win32.join(profile, 'customer-model-transport.json'));
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'baseUrl,connectionId,purpose,token,version' ||
        value.version !== 2 || !['inference', 'browser-only'].includes(value.purpose) || value.baseUrl !== 'http://127.0.0.1:49281' ||
        typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token) || typeof value.connectionId !== 'string' || !uuid.test(value.connectionId))
      throw new Error('Protected original Windows broker connection required');
    return Object.freeze(value); };
  const connection = read();
  const authorize = async () => { assertOwner(); const cfg = privateJson(path.win32.join(profile, 'ipc', 'sdk-ipc.json'));
    if (typeof cfg.token !== 'string' || !cfg.token || cfg.token.length > 16384 || /[\r\n]/.test(cfg.token)) throw new Error('Private Windows SDK required');
    const response = await fetch('http://127.0.0.1:49117/customer-guest/session-authority', { method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-aglit-sdk-authorization': cfg.token }, body: JSON.stringify({ sessionId }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) });
    const result = await boundedPrivateJson(response); assertOwner();
    if (!result || typeof result !== 'object' || Array.isArray(result) ||
      !('local_installation_id' in result) || !('sessionId' in result) ||
      Object.keys(result).sort().join(',') !== 'local_installation_id,sessionId' || result.local_installation_id !== owner.installationId || result.sessionId !== sessionId ||
        JSON.stringify(read()) !== JSON.stringify(connection)) throw new Error('Actual original Windows session revoked'); };
  const assertLive = async () => { await authorize();
    // Two fresh native job observations can each require a Windows process
    // inventory. Require their response before any action, with a bounded wait.
    const deadline = AbortSignal.timeout(30000); let health: Awaited<ReturnType<typeof boundedPrivateJson>>;
    try { const response = await fetch(connection.baseUrl + customerGuestBrowserHealthPath, { redirect: 'error',
      headers: { authorization: 'Bearer ' + connection.token, 'x-aglit-guest-session-id': sessionId }, signal: AbortSignal.any([signal, deadline]) });
      health = await boundedPrivateJson(response);
    } catch (error) {
      if (deadline.aborted && !signal.aborted) throw new CustomerWindowsBrowserReadinessTimeout();
      throw error;
    }
    assertOwner();
    const workerProof = health ? [
      Object.keys(health).sort().join(',') === 'accountId,authMode,brokerReady,connectionId,enrollmentRevision,installationId,kind,model,nativeBrowser,ok,provider,vmId',
      health.kind === 'customer-windows-guest-model-service-v1',
      health.brokerReady === true && health.ok === true,
      health.authMode === 'customer-local-owner',
      health.nativeBrowser === true,
      health.connectionId === connection.connectionId,
      ['installationId', 'vmId', 'enrollmentRevision'].every(k => health[k] === owner[k as keyof typeof owner]),
      uuid.test(health.accountId) && ['codex', 'grok', 'claude'].includes(health.provider),
      typeof health.model === 'string' && /^[A-Za-z0-9._:/-]{1,128}$/.test(health.model),
      JSON.stringify(read()) === JSON.stringify(connection),
    ] : [false];
    const rejectedProof = workerProof.indexOf(false);
    // A fixed proof index identifies an actual admission failure without logging
    // the private connection, account, SDK token or enrollment values.
    if (rejectedProof >= 0) throw new Error('Actual selected Windows browser worker unavailable (proof ' + rejectedProof + ')');
    await authorize(); };
  const assertConnection = () => { assertOwner(); if (JSON.stringify(read()) !== JSON.stringify(connection)) throw new Error('Original Windows broker connection replaced'); };
  return Object.freeze({ connection, assertOwner, assertConnection, authorize, assertLive });
}
/** Native main composition only. Never mount registration as IPC, HTTP, env or JSON config. */
export function registerCustomerWindowsNativeBrowserResolver(registration: CustomerWindowsNativeBrowserRegistration): () => void {
  if (process.platform !== 'win32' || windowsBrowserRegistration || !registration ||
      typeof registration.assertGuestSession !== 'function' || typeof registration.resolveBrowserClient !== 'function')
    throw new Error('Native Windows browser resolver registration unavailable');
  windowsBrowserRegistration = registration;
  return () => { if (windowsBrowserRegistration === registration) windowsBrowserRegistration = undefined; };
}

/** Invoke the existing private SDK authorization route; identifiers are lookup only. */
export async function assertCustomerNativeBrowserSession(profile: string, sessionId: string, signal: AbortSignal) {
  if (process.platform === 'win32') {
    const registration = windowsBrowserRegistration;
    if (!registration) { const broker = await windowsPrivateBroker(profile, sessionId, signal); await broker.authorize(); return; }
    if (process.env.AGLIT_LOCAL_GUEST !== '1' || !session.test(sessionId) || signal.aborted)
      throw new Error('Held Windows guest browser session authority required');
    await registration.assertGuestSession({ profile, sessionId, signal });
    if (windowsBrowserRegistration !== registration || signal.aborted) throw new Error('Windows browser session authority revoked');
    return;
  }
  const owner = readCustomerGuestLocalOwner();
  if (!owner || owner.kind !== 'customer-local-guest-owner-v1' || !session.test(sessionId))
    throw new Error('Native local guest session required');
  const ipc = path.join(profile, 'ipc');
  const ipcStat = fs.lstatSync(ipc);
  if (!ipcStat.isDirectory() || ipcStat.isSymbolicLink() || ipcStat.uid !== process.getuid?.() ||
      fs.realpathSync(ipc) !== ipc) throw new Error('Private guest SDK directory unavailable');
  const fd = fs.openSync(path.join(profile, 'ipc/sdk-ipc.json'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let token: string;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid?.() || st.nlink !== 1 || (st.mode & 0o077) || st.size > 16384)
      throw new Error('Private guest SDK authorization unavailable');
    const cfg = JSON.parse(fs.readFileSync(fd, 'utf8'));
    if (typeof cfg.token !== 'string' || !cfg.token || cfg.token.length > 1024 || /[\r\n]/.test(cfg.token))
      throw new Error('Private guest SDK authorization unavailable');
    token = cfg.token;
  } finally { fs.closeSync(fd); }
  const port = process.env.SERVER_PORT ?? '49117';
  if (!/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('Guest SDK unavailable');
  const response = await fetch(`http://127.0.0.1:${port}/customer-guest/session-authority`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-aglit-sdk-authorization': token },
    body: JSON.stringify({ sessionId }), signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  if (!response.ok) throw new Error('Actual guest session is not authorized');
  const result = await response.json();
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
      !('local_installation_id' in result) || !('sessionId' in result) ||
      Object.keys(result).sort().join(',') !== 'local_installation_id,sessionId' ||
      result.local_installation_id !== owner.installationId || result.sessionId !== sessionId ||
      JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner))
    throw new Error('Actual guest session authorization changed');
}

/** A native registry capability, never an HTTP/IPC response or model tool input. */
export async function resolveCustomerNativeBrowserClient(deps: {
  profile: string; sessionId: string; signal: AbortSignal;
  /** Existing consolidated guest SDK/registry authorization for this actual session. */
  assertGuestSession(): Promise<void>;
}): Promise<CustomerNativeBrowserClient> {
  if (process.platform === 'win32') {
    const registration = windowsBrowserRegistration;
    if (!registration) {
      await deps.assertGuestSession(); const broker = await windowsPrivateBroker(deps.profile, deps.sessionId, deps.signal);
      const assertLive = async () => { await deps.assertGuestSession(); await broker.assertLive(); await deps.assertGuestSession(); broker.assertOwner(); };
      await assertLive();
      return Object.freeze({ proxyBaseUrl: broker.connection.baseUrl + '/backend-api/codex', assertLive,
        headers(affinityId: string) { broker.assertConnection(); if (!session.test(affinityId)) throw new Error('Actual Windows browser affinity required');
          return Object.freeze({ authorization: 'Bearer ' + broker.connection.token, 'x-aglit-guest-session-id': deps.sessionId, 'x-aglit-session-id': affinityId }); } });
    }
    if (process.env.AGLIT_LOCAL_GUEST !== '1' || !session.test(deps.sessionId) || deps.signal.aborted)
      throw new Error('Held Windows guest browser connection required');
    await deps.assertGuestSession();
    const client = await registration.resolveBrowserClient(deps);
    const url = new URL(client.proxyBaseUrl);
    if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port ||
        url.username || url.password || url.search || url.hash ||
        !['/', '/v1', '/v1/', '/backend-api/codex', '/backend-api/codex/'].includes(url.pathname))
      throw new Error('Windows browser worker must use its private loopback connection');
    const assertLive = async () => {
      if (windowsBrowserRegistration !== registration || deps.signal.aborted) throw new Error('Windows browser resolver revoked');
      await deps.assertGuestSession(); await client.assertLive();
      if (windowsBrowserRegistration !== registration || deps.signal.aborted) throw new Error('Windows browser resolver revoked');
    };
    await assertLive();
    return Object.freeze({ proxyBaseUrl: url.href, assertLive,
      headers(affinityId: string) {
        if (windowsBrowserRegistration !== registration || deps.signal.aborted || !session.test(affinityId))
          throw new Error('Windows browser resolver revoked');
        const headers = client.headers(affinityId);
        if (Object.keys(headers).sort().join(',') !== 'authorization,x-aglit-guest-session-id,x-aglit-session-id' ||
            !/^Bearer [a-f0-9]{64}$/.test(headers.authorization) || headers['x-aglit-session-id'] !== affinityId ||
            headers['x-aglit-guest-session-id'] !== deps.sessionId)
          throw new Error('Invalid Windows browser worker delegation');
        return Object.freeze({ ...headers });
      },
    });
  }
  const expected = path.join(os.homedir(), 'Library/Application Support/Aglit Customer Guest/profile');
  if (process.platform !== 'darwin' || process.env.AGLIT_LOCAL_GUEST !== '1' ||
      ['AGLIT_MANAGED_DEVICE', 'AGLIT_MANAGED_RUNTIME'].some(key => process.env[key] === '1') ||
      process.env.AGLIT_MANAGED_DEVICE_ID || deps.profile !== expected || !session.test(deps.sessionId) ||
      !/^VirtualMac/.test(execFileSync('/usr/sbin/sysctl', ['-n', 'hw.model'], { encoding: 'utf8', timeout: 2000 }).trim()))
    throw new Error('Verified local customer guest browser client required');
  const read = (): PrivateConnection => {
    for (const directory of [path.dirname(expected), expected]) {
      const st = fs.lstatSync(directory);
      if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid?.() ||
          (st.mode & 0o077) || fs.realpathSync(directory) !== directory)
        throw new Error('Private guest browser connection unavailable');
    }
    const fd = fs.openSync(path.join(expected, 'customer-model-transport.json'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.uid !== process.getuid?.() || st.nlink !== 1 ||
          (st.mode & 0o777) !== 0o600 || st.size < 1 || st.size > 4096)
        throw new Error('Private guest browser connection unavailable');
      const value = JSON.parse(fs.readFileSync(fd, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          !((value.version === 1 && Object.keys(value).sort().join(',') === 'baseUrl,connectionId,token,version') ||
            (value.version === 2 && Object.keys(value).sort().join(',') === 'baseUrl,connectionId,purpose,token,version' &&
              ['inference', 'browser-only'].includes(value.purpose))) || value.baseUrl !== 'http://127.0.0.1:49281' ||
          typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token) ||
          typeof value.connectionId !== 'string' || !uuid.test(value.connectionId))
        throw new Error('Private guest browser connection unavailable');
      return value;
    } finally { fs.closeSync(fd); }
  };
  await deps.assertGuestSession();
  const connection = read();
  const assertLive = async () => {
    if (deps.signal.aborted) throw new Error('Customer browser connection revoked');
    await deps.assertGuestSession();
    const current = read();
    if (current.connectionId !== connection.connectionId || current.token !== connection.token ||
        current.version !== connection.version || ('purpose' in current ? current.purpose : undefined) !== ('purpose' in connection ? connection.purpose : undefined))
      throw new Error('Customer browser connection replaced');
  };
  await assertLive();
  const response = await fetch(connection.baseUrl + '/health', {
    headers: { authorization: 'Bearer ' + connection.token },
    signal: AbortSignal.any([deps.signal, AbortSignal.timeout(5000)]),
  });
  if (response.status !== 200) throw new Error('Customer native browser transport unavailable');
  const text = await response.text();
  if (text.length > 1024) throw new Error('Invalid private browser health response');
  const health = JSON.parse(text);
  if (health.ok !== true || health.authMode !== 'customer-local-owner' || health.nativeBrowser !== true)
    throw new Error('Select an approved ChatGPT account for native browser access');
  await assertLive();
  return Object.freeze({
    proxyBaseUrl: connection.baseUrl + '/backend-api/codex',
    assertLive,
    /** Native wrapper only: never return these delegated headers to renderer/model code. */
    headers(affinityId: string) {
      if (!session.test(affinityId) || deps.signal.aborted) throw new Error('Invalid native browser affinity');
      return Object.freeze({ authorization: 'Bearer ' + connection.token,
        'x-aglit-session-id': affinityId, 'x-aglit-guest-session-id': deps.sessionId });
    },
  });
}
