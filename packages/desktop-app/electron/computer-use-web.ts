import { createCipheriv, randomBytes, randomUUID, sign } from 'node:crypto';
import { buildEmployeeChatPath, buildRemoteBrowserRoutePath } from '@aglit-ai/types';
import { readRemoteDeviceIdentity } from '../api/src/services/remote/remote-device-identity';
import type { RemoteSessionService } from '../api/src/services/remote/remote-session-service';

type Dependencies = {
  profile: string;
  origin(): string;
  account(): Promise<{ userId: string; email: string; headers: Record<string, string> }>;
  device(): Promise<{ deviceId: string; ownerId: string; enabled: boolean; clientOnly: boolean }>;
  sessionTransfer(): Promise<{ sessionId: string; csrfToken: string }>;
  sessions: RemoteSessionService;
  open(url: string): Promise<void>;
  /** Which browser `open` uses: the connected automation Chrome profile that
   * agents drive, or the operating system's default browser. */
  browser?: 'automation' | 'default';
};

/** Legacy source aliases are the same original private Dev Worker (see
 * scripts/dev/private-dev-origins.cjs), not a newly selected account server. */
export function resolveComputerUseWebOrigin(environment: string, apiOrigin: string,
  appOrigin: string, selected: string | null, sourceDevelopment: boolean) {
  apiOrigin = new URL(apiOrigin).origin;
  if (!['production','dev','staging'].includes(environment)) throw Error('CLI environment required');
  if (selected) {
    if (new URL(selected).origin !== apiOrigin) throw Error('Selected account server differs');
    return new URL(selected).origin;
  }
  const expected = environment === 'dev' ? 'https://dev.aglit.ai' :
    environment === 'staging' ? 'https://staging.aglit.ai' : new URL(appOrigin).origin;
  const legacyDev = sourceDevelopment && environment === 'dev' &&
    ['https://console.aglit.app','http://127.0.0.1:58887'].includes(apiOrigin);
  const hostedEnvironment = /^(?:(?:api|console)\.)?(dev|staging)\.aglit\.ai$/.exec(new URL(apiOrigin).hostname)?.[1];
  if ((environment === 'dev' || environment === 'staging') && apiOrigin !== expected && !legacyDev ||
      environment === 'production' && hostedEnvironment)
    throw Error('CLI and local runtime account environments differ');
  return expected;
}

/** Older native Google logins predate persisted app-session cookies. Complete
 * the ordinary account-provider flow rather than treating session transfer as
 * available for every authenticated request. Its passkey/admission gates remain
 * authoritative, and no provider token enters the browser handoff. */
export async function transferComputerUseWebSession(
  current: { user: { id: string; email: string; provider: string }; tokens: { accessToken: string };
    publicApiSession?: { sessionId: string } },
  request: (route: string, body: Record<string, unknown>, method?: 'GET' | 'POST') => Promise<any>,
) {
  if (current.publicApiSession?.sessionId || current.user.provider !== 'google')
    return request('/users/me/session-transfer', {});
  const result = await request('/users/create-with-oauth', {
    provider: 'google', accessToken: current.tokens.accessToken,
  }, 'POST');
  if (result.user?.id !== current.user.id ||
      result.user?.email?.trim().toLowerCase() !== current.user.email.trim().toLowerCase() ||
      !result.sessionId || !result.csrfToken)
    throw Error('Complete the existing account verification before opening Aglit web');
  return { sessionId: result.sessionId, csrfToken: result.csrfToken };
}

/** Protected native bootstrap transport. Only the authenticated local SDK may
 * invoke this; account/session credentials and pairing codes never enter tools,
 * native command results, logs, URL queries or the remote relay in plaintext. */
export async function openComputerUseWeb(
  deps: Dependencies,
  target: { employeeId?: string; deviceId?: string } = {},
) {
  const origin = new URL(deps.origin()).origin;
  if (!origin.startsWith('https://')) throw Error('Aglit Console requires the selected HTTPS account origin');
  // Hosted Dev and Staging serve the public website on the account host; only
  // the console. alias of the same backend serves Console pages. Open the
  // browser there. The handoff stays bound to the account origin, which the
  // Console's handoff page accepts for its alias.
  const consoleOrigin = /^https:\/\/(?:dev|staging)\.aglit\.ai$/.test(origin)
    ? 'https://console.' + new URL(origin).hostname : origin;
  const account = await deps.account(), device = await deps.device();
  if (!device.enabled || device.ownerId !== account.userId || !device.deviceId)
    throw Error('Sign in as this computer owner and complete device enrollment before running aglit console');
  const deviceUrl = (deviceId: string) => new URL(buildRemoteBrowserRoutePath('deviceHome', { deviceId }), origin);
  const localDeviceUrl = deviceUrl(device.deviceId);
  const destination = target.employeeId
    ? new URL(buildEmployeeChatPath(target.employeeId, { deviceId: target.deviceId }), origin)
    : target.deviceId ? deviceUrl(target.deviceId)
      : device.clientOnly ? new URL(buildRemoteBrowserRoutePath('employeeChat', {}), origin) : localDeviceUrl;
  // A fullscreen stream opened on its own capture display creates a feedback loop.
  if (target.employeeId && target.deviceId !== device.deviceId) {
    destination.searchParams.set('desktopFullscreen', '1');
  }
  const destinationPath = destination.pathname + destination.search;
  const consoleUrl = new URL(destinationPath, consoleOrigin).href;
  // The handoff verifies a browser against this computer's incoming endpoint.
  // An outbound client has no such endpoint. Use ordinary browser sign-in
  // and let the selected target enforce its own device verification.
  if (device.clientOnly) {
    if (target.deviceId === device.deviceId)
      throw Error('Remote Control is off on this computer. Choose another computer.');
    await deps.open(consoleUrl);
    return { opened: true, signed_in: false, browser: deps.browser ?? 'default', url: consoleUrl,
      next: 'Sign in to the Console and verify the selected computer if prompted.' };
  }
  const transfer = await deps.sessionTransfer();
  if (!transfer.sessionId || !transfer.csrfToken) throw Error('Sign in to this environment before running aglit console');
  const handoffHeaders = { Cookie: 'aglit_session_id=' + encodeURIComponent(transfer.sessionId),
    'X-AGLIT-CSRF': transfer.csrfToken };

  const identity = await readRemoteDeviceIdentity(deps.profile);
  const clientInstanceId = randomUUID(), expiresAt = Date.now() + 120000;
  const challenge = await deps.sessions.ensurePendingChallenge({
    userEmail: account.email, clientInstanceId,
    deviceFingerprint: deps.sessions.computeDeviceFingerprint(account.email, undefined, clientInstanceId),
    deviceLabel: 'Aglit Console (local CLI)',
  });
  const pending = (await deps.sessions.getPendingChallengesForUser(account.email, true))
    .find(value => value.challengeId === challenge.challengeId);
  if (!pending?.code) throw Error('Local browser approval unavailable');
  const key = randomBytes(32), iv = randomBytes(12);
  const payload = JSON.stringify({ version: 1, origin, expiresAt, deviceId: device.deviceId,
    account: account.email.trim().toLowerCase(), clientInstanceId, challengeId: challenge.challengeId,
    code: pending.code, identityFingerprint: identity.fingerprint,
    sessionId: transfer.sessionId, csrfToken: transfer.csrfToken,
    ...(destination !== localDeviceUrl ? { destination: destinationPath } : {}) });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(origin));
  const ciphertext = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64url');
  const envelope = { deviceId: device.deviceId, ciphertext, iv: iv.toString('base64url'), expiresAt };
  const signature = sign('RSA-SHA256', Buffer.from(JSON.stringify([
    'aglit-web-handoff-v1', origin, envelope.deviceId, envelope.ciphertext, envelope.iv, expiresAt,
  ])), identity.key).toString('base64');
  // Resolve the account path on the same selected origin; never accept a CLI server override.
  const endpoint = new URL('/api/users/me/web-handoff', origin);
  const response = await fetch(endpoint, { method: 'POST', headers: {
    ...handoffHeaders, Origin: origin, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ ...envelope, signature }), redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error('Browser authorization failed (' + response.status + ')');
  const receipt = await response.json() as { ticket: string; expiresAt: number };
  if (!/^[A-Za-z0-9_-]{43}$/.test(receipt.ticket) || receipt.expiresAt !== expiresAt)
    throw Error('Invalid browser handoff response');
  const cleanup = async () => {
    await fetch(new URL(endpoint.pathname + '/' + receipt.ticket, origin), { method: 'DELETE',
      headers: { ...handoffHeaders, Origin: origin }, redirect: 'error', signal: AbortSignal.timeout(10000) }).catch(() => undefined);
  };
  // Normal producer lifecycle retires an unopened encrypted handoff; no cleanup job.
  const timer = setTimeout(() => { void cleanup(); }, 125000); timer.unref();
  const current = await deps.account(), currentDevice = await deps.device();
  if (deps.origin() !== origin || current.userId !== account.userId || current.email !== account.email ||
      currentDevice.deviceId !== device.deviceId || !currentDevice.enabled || currentDevice.clientOnly) {
    clearTimeout(timer); await cleanup(); throw Error('Account or device changed during browser authorization');
  }
  // The public homepage can be served by the marketing app in Dev. Start
  // on the public bootstrap route; device routes require a browser session
  // before they can render the handoff that establishes that session.
  const url = new URL('/remote-access/', consoleOrigin);
  url.searchParams.set('desktopWeb', '1');
  url.hash = new URLSearchParams({ ticket: receipt.ticket, key: key.toString('base64url') }).toString();
  key.fill(0);
  try { await deps.open(url.href); }
  catch { clearTimeout(timer); await cleanup(); throw Error('Unable to open authenticated Aglit Console'); }
  // The browser uses up this computer's local approval when its verification
  // finishes. Wait briefly so the caller knows the browser profile is signed in
  // before it opens its own tab. Stay well inside the CLI's 30 second reply budget.
  let signedIn = false;
  for (const deadline = Date.now() + 20000; !signedIn && Date.now() < deadline;) {
    await new Promise(resolve => setTimeout(resolve, 750));
    signedIn = !(await deps.sessions.getPendingChallengesForUser(account.email))
      .some(value => value.challengeId === challenge.challengeId);
  }
  return { opened: true, signed_in: signedIn, browser: deps.browser ?? 'default', url: consoleUrl,
    next: signedIn
      ? 'This browser profile is signed in and verified by this computer. Open ' + new URL('/', consoleOrigin).href +
        ' or the url above in your own tab. Do not reload or reuse the sign-in tab.'
      : 'Sign-in is still finishing in the opened tab. Check again in a few seconds; run aglit console again only if the tab shows an error.' };
}

/** True when this profile's automation Chrome is connected, so a handoff can be
 * delivered to the browser agents drive instead of the system default browser. */
export async function computerUseAutomationBrowserConnected(profile: string): Promise<boolean> {
  try {
    const { browserExtensionRuntime } = await import('../api/src/utils/browser-extension-runtime');
    const connection = await Promise.race([browserExtensionRuntime().host.resolveConnection(profile),
      new Promise<null>(resolve => { setTimeout(() => resolve(null), 5000).unref(); })]);
    return Boolean(connection?.socketPath && connection.extensionId);
  } catch { return false; }
}

/** Open Dev's encrypted handoff in the exact connected automation profile.
 * The system browser may be Safari or a different Chrome profile. Never fall
 * back to it after issuing a handoff intended for the managed browser. */
export async function openComputerUseWebInChrome(profile: string, url: string, label = 'Aglit Dev Console'): Promise<void> {
  const { browserExtensionRuntime } = await import('../api/src/utils/browser-extension-runtime');
  const connection = await browserExtensionRuntime().host.resolveConnection(profile);
  const { OpenBrowserUseClient } = await import('open-browser-use-sdk');
  const sessionId = 'aglit-console-' + randomUUID();
  const client = new OpenBrowserUseClient({ socketPath: connection.socketPath,
    sessionId, turnId: sessionId, timeoutMs: 20_000 });
  try {
    await client.request('aglit.authenticate', { token: connection.token });
    const info = await client.request('getInfo') as { version?: string; metadata?: { extensionId?: string } };
    if (info.metadata?.extensionId !== connection.extensionId)
      throw Error('Original browser extension identity changed');
    await client.request('nameSession', { name: label });
    const tab = await client.request('createTab') as { id?: number };
    if (typeof tab.id !== 'number' || !Number.isSafeInteger(tab.id)) throw Error('The automation browser did not create a Console tab');
    await client.request('navigateTab', { tabId: tab.id, url });
    await client.request('markHandoff', { tabId: tab.id });
  } finally { client.close(); }
}
