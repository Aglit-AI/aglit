import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

type PrivateConnection = { version: 1; baseUrl: string; token: string; connectionId: string };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const session = /^[A-Za-z0-9._-]{1,128}$/;

/** A native registry capability, never an HTTP/IPC response or model tool input. */
export async function resolveCustomerNativeBrowserClient(deps: {
  profile: string; sessionId: string; signal: AbortSignal;
  /** Existing consolidated guest SDK/registry authorization for this actual session. */
  assertGuestSession(): Promise<void>;
}) {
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
      if (!value || Object.keys(value).sort().join(',') !== 'baseUrl,connectionId,token,version' ||
          value.version !== 1 || value.baseUrl !== 'http://127.0.0.1:49281' ||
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
    if (current.connectionId !== connection.connectionId || current.token !== connection.token)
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
