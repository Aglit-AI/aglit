import { useEffect, useRef, useState } from 'react';
import { DESKTOP_SOURCE_KEY } from '../components/chat/live-stream/desktopVideoDemand';
import { buildRemoteBrowserRoutePath, isChatRoutePath, isHostedEnvironmentAppHostname, REMOTE_ROUTE_PATTERNS } from '@aglit-ai/types';
import { browserAccountServerOrigin, saveBrowserAccountServerSession } from '../config/browserAccountServer';
type Handoff = { version: 1; origin: string; expiresAt: number; deviceId: string; account: string;
  clientInstanceId: string; challengeId: string; code: string; identityFingerprint: string;
  sessionId?: string; csrfToken?: string; destination?: string };
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') +
  '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
const valid = (v: Handoff, origin: string): boolean => v?.version === 1 && v.origin === origin &&
  Number.isSafeInteger(v.expiresAt) && v.expiresAt > Date.now() && v.expiresAt <= Date.now() + 120000 &&
  /^[A-Za-z0-9._:-]{1,128}$/.test(v.deviceId) && /^[a-f0-9-]{36}$/.test(v.clientInstanceId) &&
  /^[a-f0-9-]{36}$/.test(v.challengeId) && /^[0-9]{6}$/.test(v.code) &&
  /^[a-f0-9]{64}$/.test(v.identityFingerprint) && typeof v.account === 'string' &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.account);

async function readBrowserAccountEmail(): Promise<string | null> {
  const response = await fetch('/api/users/me', {
    credentials: 'include', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Could not verify browser account (HTTP ${response.status})`);
  const account = await response.json();
  return typeof account?.user?.email === 'string' ? account.user.email.trim().toLowerCase() : null;
}

/** Protected native account handoff, then ordinary PAKE and E2E setup.
 * No device/private key or account bearer enters a URL. */
export function DesktopWebPage() {
  const started = useRef(false);
  const [message, setMessage] = useState('Opening your Aglit account…');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    let step = 'read the desktop sign-in';
    void (async () => {
      const fragment = new URLSearchParams(location.hash.slice(1));
      const ticket = fragment.get('ticket'), wrappingKey = fragment.get('key');
      const handoffUrl = new URL(location.href);
      handoffUrl.hash = '';
      history.replaceState(history.state, '', handoffUrl);
      if (!ticket && !wrappingKey) {
        // The one-time ticket is gone after a reload or a second visit. A browser
        // that already holds the account session continues to the Console.
        if (await readBrowserAccountEmail().catch(() => null)) { location.replace('/'); return; }
      }
      if (!ticket || !wrappingKey || !/^[A-Za-z0-9_-]{43}$/.test(ticket) ||
          !/^[A-Za-z0-9_-]{43}$/.test(wrappingKey)) throw Error('Invalid browser authorization.');
      step = 'redeem the desktop sign-in';
      const response = await fetch('/auth/web-handoff/redeem', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket }),
        credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000) });
      if (!response.ok) {
        step = `redeem the desktop sign-in (HTTP ${response.status})`;
        throw Error('Browser authorization was rejected.');
      }
      step = 'validate the desktop sign-in';
      const envelope = await response.json();
      if (!envelope || !/^[A-Za-z0-9_-]{32,32768}$/.test(envelope.ciphertext) ||
          !/^[A-Za-z0-9_-]{16}$/.test(envelope.iv)) throw Error('Invalid browser authorization.');
      const rawKey = bytes(wrappingKey);
      const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
      rawKey.fill(0);
      const decrypt = (origin: string) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(envelope.iv),
        additionalData: new TextEncoder().encode(origin) }, key, bytes(envelope.ciphertext));
      let origin = location.origin, plaintext: ArrayBuffer;
      try { plaintext = await decrypt(origin); }
      catch (error) {
        // The gateway serves admitted Console aliases on the original account
        // backend. Keep the native handoff bound to that account origin.
        const account = new URL(origin);
        const hostname = account.hostname.replace(/^console\./, '');
        if (account.protocol !== 'https:' || account.port || hostname === account.hostname ||
            !isHostedEnvironmentAppHostname(account.hostname) || !isHostedEnvironmentAppHostname(hostname)) throw error;
        account.hostname = hostname;
        origin = account.origin;
        plaintext = await decrypt(origin);
      }
      const handoff = JSON.parse(new TextDecoder().decode(plaintext)) as Handoff;
      new Uint8Array(plaintext).fill(0);
      if (!valid(handoff, origin) || handoff.deviceId !== envelope.deviceId || handoff.expiresAt !== envelope.expiresAt ||
          typeof handoff.sessionId !== 'string' || !handoff.sessionId || handoff.sessionId.length > 16384 ||
          typeof handoff.csrfToken !== 'string' || !handoff.csrfToken || handoff.csrfToken.length > 8192)
        throw Error('Browser authorization does not match this environment.');
      const localDevicePath = buildRemoteBrowserRoutePath('deviceHome', { deviceId: handoff.deviceId });
      const destination = new URL(handoff.destination ?? localDevicePath, location.origin);
      const allowedPath = isChatRoutePath(destination.pathname) ||
        destination.pathname === REMOTE_ROUTE_PATTERNS.deviceHome ||
        destination.pathname === `${REMOTE_ROUTE_PATTERNS.deviceHome}/`;
      if (destination.origin !== location.origin || destination.username || destination.password || !allowedPath)
        throw Error('Invalid Console destination.');
      step = 'restore the account session';
      const selectedOrigin = browserAccountServerOrigin();
      if (selectedOrigin && selectedOrigin !== handoff.origin && selectedOrigin !== location.origin)
        throw Error('The selected account server does not match this desktop sign-in.');
      // This endpoint sets cookies for the same session on each call. Retry a
      // transient transport failure without redeeming the one-use ticket again.
      const syncSession = () => fetch('/auth/session/sync', { method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: handoff.sessionId, csrfToken: handoff.csrfToken }),
        redirect: 'error', signal: AbortSignal.timeout(15000) });
      let sync = await syncSession().catch(() => null);
      if ((!sync || sync.status >= 500) && handoff.expiresAt - Date.now() > 15000)
        sync = await syncSession();
      if (!sync?.ok) throw Error('Your desktop account session could not be restored.');
      delete handoff.sessionId; delete handoff.csrfToken;
      step = 'verify the restored account';
      const expectedEmail = handoff.account.trim().toLowerCase();
      if (selectedOrigin) {
        const response = await fetch('/auth/native/browser-session', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw Error('The selected account session could not be restored.');
        const session = await response.json();
        if (typeof session?.user?.email !== 'string' || session.user.email.trim().toLowerCase() !== expectedEmail)
          throw Error('The browser account does not match the authorized desktop account.');
        saveBrowserAccountServerSession(selectedOrigin, session);
      } else if (await readBrowserAccountEmail() !== expectedEmail) {
        throw Error('The browser account does not match the authorized desktop account.');
      }
      // Set the device route for the runtime client without reloading the app
      // while the short-lived browser approval is still being redeemed.
      const localDeviceUrl = new URL(localDevicePath, location.origin);
      localDeviceUrl.searchParams.set('desktopWeb', '1');
      history.replaceState(history.state, '', localDeviceUrl);
      const [{ runtimeAPI }, auth, { authenticateRemoteSurface }, identity] = await Promise.all([
        import('../api/runtime-api'), import('../config/api-auth-storage'),
        import('../utils/remoteSurfaceAuthApi'), import('@aglit-ai/public-api-client/browser-device-identity'),
      ]);
      auth.setRemoteUserEmail(expectedEmail);
      sessionStorage.setItem('aglit.desktopWeb.client.v1', JSON.stringify({
        account: expectedEmail, clientInstanceId: handoff.clientInstanceId,
        // The originating desktop can differ from the requested destination.
        previewSourceDeviceId: handoff.deviceId,
      }));
      step = 'verify this browser';
      setMessage('Verifying this browser and establishing encryption…');
      const result = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
        clientInstanceId: handoff.clientInstanceId, authenticatedEmail: handoff.account,
        useSharedClientIdentity: true, logPrefix: '[Desktop web]',
        request: async (body, { requestNonce }) => identity.authenticateRemoteDevicePairing({
          code: handoff.code, binding: { deviceId: handoff.deviceId, authenticatedEmail: handoff.account,
            challengeId: handoff.challengeId, clientInstanceId: handoff.clientInstanceId,
            clientSigningPublicKey: body.signingPublicKey, clientEncryptionPublicKey: body.encryptionPublicKey },
          request: async pairing => {
            step = pairing.stage === 'start' ? 'start browser verification' : 'finish browser verification';
            if (handoff.expiresAt <= Date.now()) throw Error('Browser authorization expired.');
            const response = await authenticateRemoteSurface({ deviceId: handoff.deviceId,
              includeRemoteSessionToken: false, bootstrapNonce: requestNonce,
              body: { ...body, deviceId: handoff.deviceId, challengeId: handoff.challengeId, pairing } });
            if (!response.ok) {
              step += ` (HTTP ${response.status})`;
              throw Error('The computer could not finish browser verification.');
            }
            step = pairing.stage === 'start' ? 'validate the browser challenge' : 'validate the verified browser session';
            return response.payload;
          },
        }),
      });
      handoff.code = '';
      if (!result?.bootstrap?.sessionId || !result.bootstrap.sessionToken)
        throw Error('Encrypted browser verification did not complete.');
      step = 'establish the encrypted connection';
      const ready = await runtimeAPI.ensureRemoteSessionEncryptionReady({ source: 'desktop-web' });
      if (!ready.ready) throw Error('Encrypted browser connection is unavailable.');
      // Other tabs need only the physical source for feedback prevention. Never
      // share this tab's client identity or use the hint for authentication.
      try {
        localStorage.setItem(DESKTOP_SOURCE_KEY, handoff.deviceId);
      } catch { /* This tab still has the scoped handoff. */ }
      location.replace(destination.href);
    })().catch(error => {
      const identityChanged = error instanceof Error &&
        error.message === 'Computer identity changed. Connection refused; verify the replacement on the original computer.';
      setFailed(true);
      setMessage(identityChanged
        ? 'This browser has a different saved identity for this computer. Verify the replacement on the original computer.'
        : `Could not ${step}. Run aglit console again.`);
    });
  }, []);
  return <main className="flex min-h-screen items-center justify-center p-8">
    <div role={failed ? 'alert' : 'status'}><h1 className="text-xl font-semibold">Aglit</h1><p>{message}</p></div>
  </main>;
}
