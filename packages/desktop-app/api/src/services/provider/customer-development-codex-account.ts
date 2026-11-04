import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExpiringCredentialCache } from '@aglit-ai/runtime-api/provider/expiring-credentials';
import { readCustomerGuestLocalOwner } from '../user/customer-guest-local-owner';
import { parseCustomerMacModelSelection } from '../../../../electron/customer-mac-model-selection-contract';
import { customerDevelopmentCodexAuthPath, parseCustomerDevelopmentCodexAuthRequest, parseCustomerDevelopmentCodexAuthTokens, type CustomerDevelopmentCodexAuthTokens } from '../../../../electron/customer-guest-service-contract';

const accessTokens = createExpiringCredentialCache<CustomerDevelopmentCodexAuthTokens>();

/** Explicit source-development account routing, never a failed-proxy fallback. */
export function usesCustomerDevelopmentCodexAccount(): boolean {
  if (process.env.NODE_ENV !== 'development' || process.env.AGLIT_LOCAL_GUEST !== '1' ||
      process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_MANAGED_RUNTIME === '1' ||
      process.env.AGLIT_MANAGED_DEVICE_ID) return false;
  const owner = readCustomerGuestLocalOwner();
  if (owner?.kind !== 'customer-local-guest-owner-v1') return false;
  const profile = path.join(os.userInfo().homedir, 'Library/Application Support/Aglit Customer Guest/profile');
  const file = path.join(profile, 'mac-model-selection.json');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd), named = fs.lstatSync(file);
    if (!stat.isFile() || stat.uid !== owner.guestUid || stat.nlink !== 1 ||
        (stat.mode & 0o777) !== 0o600 || stat.size < 1 || stat.size > 4096 ||
        fs.realpathSync(file) !== file || stat.dev !== named.dev || stat.ino !== named.ino)
      throw Error('Original development model selection required');
    const selection = parseCustomerMacModelSelection(JSON.parse(fs.readFileSync(fd, 'utf8')), owner);
    const after = fs.fstatSync(fd);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs)
      throw Error('Original development model selection changed');
    // The physically signed customer source container exercises the native
    // broker and its held worker admission. This only disables direct account
    // handoff; the flag itself grants no broker/session authorization.
    return selection.provider === 'codex' && process.env.AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER !== '1';
  } finally { fs.closeSync(fd); }
}

export function removeDevelopmentCodexProxyEnvironment(env: Record<string, string | undefined>): void {
  for (const key of ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
    'AGLIT_PUBLIC_MODEL_PROXY_BASE_URL', 'AGLIT_PUBLIC_API_ACCESS_TOKEN', 'AGLIT_PROXY_DUMMY_TOKEN',
    'AGLIT_PREFER_LOCAL_MODEL_PROXY', 'AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER']) delete env[key];
}

/** Access-only handoff from the original native refresh owner. Session homes
 * retain their own tool/config state; refresh credentials never leave that owner. */
export async function readCustomerDevelopmentCodexAuthTokens(
  sessionId: string, refresh?: { expectedAccountId: string }
): Promise<CustomerDevelopmentCodexAuthTokens> {
  let cacheKey: string | undefined;
  try {
    if (!usesCustomerDevelopmentCodexAccount() || !/^[A-Za-z0-9._-]{1,128}$/.test(sessionId))
      throw Error('Original development guest required');
    const owner = readCustomerGuestLocalOwner();
    if (owner?.kind !== 'customer-local-guest-owner-v1') throw Error('Original development guest required');
    const home = os.userInfo().homedir;
    const profile = path.join(home, 'Library/Application Support/Aglit Customer Guest/profile');
    const read = (file: string, maximum = 4096) => {
      let parent = path.dirname(file);
      while (parent !== home) {
        const st = fs.lstatSync(parent);
        if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid?.() ||
            (st.mode & 0o022) || fs.realpathSync(parent) !== parent) throw Error('Original private guest directory required');
        parent = path.dirname(parent);
      }
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const st = fs.fstatSync(fd), named = fs.lstatSync(file);
        if (!st.isFile() || st.uid !== process.getuid?.() || st.nlink !== 1 || (st.mode & 0o777) !== 0o600 ||
            st.size < 1 || st.size > maximum || fs.realpathSync(file) !== file || st.dev !== named.dev || st.ino !== named.ino)
          throw Error('Original private guest record required');
        const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd), current = fs.lstatSync(file);
        try {
          if (after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.ctimeMs !== st.ctimeMs ||
              current.dev !== st.dev || current.ino !== st.ino)
            throw Error('Original private guest record changed');
          return JSON.parse(bytes.toString('utf8'));
        } finally { bytes.fill(0); }
      } finally { fs.closeSync(fd); }
    };
    const json = async (response: Response, maximum: number) => {
      if (!response.ok || !response.body) throw Error('Original native account unavailable');
      const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
      try {
        while (true) {
          const next = await reader.read(); if (next.done) break;
          size += next.value.length;
          if (size > maximum) { next.value.fill(0); throw Error('Bounded private response required'); }
          chunks.push(next.value);
        }
        const bytes = Buffer.concat(chunks);
        try { return JSON.parse(bytes.toString('utf8')); } finally { bytes.fill(0); }
      } finally { await reader.cancel().catch(() => undefined); for (const bytes of chunks) bytes.fill(0); }
    };
    const connectionFile = path.join(profile, 'customer-model-transport.json');
    const connection = read(connectionFile);
    if (!connection || typeof connection !== 'object' || Array.isArray(connection) ||
        Object.keys(connection).sort().join(',') !== 'baseUrl,connectionId,purpose,token,version' ||
        connection.version !== 2 || connection.purpose !== 'inference' || connection.baseUrl !== 'http://127.0.0.1:49281' ||
        typeof connection.token !== 'string' || !/^[a-f0-9]{64}$/.test(connection.token) ||
        typeof connection.connectionId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(connection.connectionId))
      throw Error('Original private native broker required');
    const selectionFile = path.join(profile, 'mac-model-selection.json');
    const selection = parseCustomerMacModelSelection(read(selectionFile), owner);
    if (selection.provider !== 'codex') throw Error('Original selected Codex account required');
    cacheKey = JSON.stringify([owner, connection.connectionId, selection, sessionId]);
    const assertCurrent = async (signal: AbortSignal) => {
      if (!usesCustomerDevelopmentCodexAccount() || JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner) ||
          JSON.stringify(read(connectionFile)) !== JSON.stringify(connection) ||
          JSON.stringify(parseCustomerMacModelSelection(read(selectionFile), owner)) !== JSON.stringify(selection))
        throw Error('Original development connection changed');
      const sdk = read(path.join(profile, 'ipc/sdk-ipc.json'), 16384);
      if (typeof sdk.token !== 'string' || !sdk.token || sdk.token.length > 1024 || /[\r\n]/.test(sdk.token))
        throw Error('Original private SDK required');
      const port = process.env.SERVER_PORT ?? '49117';
      if (!/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw Error('Original guest SDK unavailable');
      const response = await fetch(`http://127.0.0.1:${port}/customer-guest/session-authority`, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/json', 'x-aglit-sdk-authorization': sdk.token },
        body: JSON.stringify({ sessionId }),
      });
      const result = await json(response, 4096);
      if (!result || typeof result !== 'object' || Array.isArray(result) ||
          Object.keys(result).sort().join(',') !== 'local_installation_id,sessionId' ||
          result.local_installation_id !== owner.installationId || result.sessionId !== sessionId ||
          JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner))
        throw Error('Original guest session changed');
    };
    const signal = AbortSignal.timeout(8000);
    await assertCurrent(signal);
    const tokens = await accessTokens.read(cacheKey, async previous => {
      const body = parseCustomerDevelopmentCodexAuthRequest(refresh
        ? { refresh: true, expectedAccountId: refresh.expectedAccountId }
        : { refresh: false, expectedAccountId: null });
      const response = await fetch(connection.baseUrl + customerDevelopmentCodexAuthPath, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + connection.token, 'x-aglit-session-id': sessionId },
        body: JSON.stringify(body),
      });
      const value = parseCustomerDevelopmentCodexAuthTokens(await json(response, 70000));
      const expected = refresh?.expectedAccountId ?? previous?.chatgptAccountId;
      if (expected && value.chatgptAccountId !== expected) throw Error('Original development account changed');
      await assertCurrent(signal);
      let expiresAt: number | null = null;
      // JWT claims only determine cache lifetime. The existing native broker
      // and original owner/session admission remain the authentication source.
      try { const claims = JSON.parse(Buffer.from(value.accessToken.split('.')[1], 'base64url').toString('utf8'));
        if (typeof claims.exp === 'number' && Number.isFinite(claims.exp)) expiresAt = claims.exp * 1000;
      } catch { /* Unknown expiry is usable but never cached indefinitely. */ }
      return { value, expiresAt };
    }, { force: Boolean(refresh) });
    if (refresh && tokens.chatgptAccountId !== refresh.expectedAccountId) throw Error('Original development account changed');
    await assertCurrent(signal);
    return tokens;
  } catch { if (cacheKey) accessTokens.invalidate(cacheKey); else accessTokens.clear(); throw Error('Original native development Codex account unavailable'); }
}
