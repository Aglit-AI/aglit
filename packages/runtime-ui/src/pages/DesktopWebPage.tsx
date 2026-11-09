import { useEffect, useRef, useState } from 'react';
const pendingKey = 'aglit.desktopWeb.pending.v1';
type Handoff = { version: 1; origin: string; expiresAt: number; deviceId: string; account: string;
  clientInstanceId: string; challengeId: string; code: string; identityFingerprint: string;
  sessionId?: string; csrfToken?: string };
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') +
  '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
const valid = (v: Handoff): boolean => v?.version === 1 && v.origin === location.origin &&
  Number.isSafeInteger(v.expiresAt) && v.expiresAt > Date.now() && v.expiresAt <= Date.now() + 120000 &&
  /^[A-Za-z0-9._:-]{1,128}$/.test(v.deviceId) && /^[a-f0-9-]{36}$/.test(v.clientInstanceId) &&
  /^[a-f0-9-]{36}$/.test(v.challengeId) && /^[0-9]{6}$/.test(v.code) &&
  /^[a-f0-9]{64}$/.test(v.identityFingerprint) && typeof v.account === 'string' &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.account);

/** Protected native account handoff, then ordinary PAKE and E2E setup.
 * No device/private key or account bearer enters a URL. */
export function DesktopWebPage() {
  const started = useRef(false);
  const [message, setMessage] = useState('Opening your Aglit account…');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      const fragment = new URLSearchParams(location.hash.slice(1));
      const ticket = fragment.get('ticket'), wrappingKey = fragment.get('key');
      history.replaceState(history.state, '', location.pathname + '?desktopWeb=1');
      if (ticket || wrappingKey) {
        sessionStorage.removeItem(pendingKey);
        if (!ticket || !wrappingKey || !/^[A-Za-z0-9_-]{43}$/.test(ticket) ||
            !/^[A-Za-z0-9_-]{43}$/.test(wrappingKey)) throw Error('Invalid browser authorization.');
        const response = await fetch('/auth/web-handoff/redeem', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket }),
          credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw Error('Browser authorization expired or was already used.');
        const envelope = await response.json();
        if (!envelope || !/^[A-Za-z0-9_-]{32,32768}$/.test(envelope.ciphertext) ||
            !/^[A-Za-z0-9_-]{16}$/.test(envelope.iv)) throw Error('Invalid browser authorization.');
        const rawKey = bytes(wrappingKey);
        const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
        rawKey.fill(0);
        const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(envelope.iv),
          additionalData: new TextEncoder().encode(location.origin) }, key, bytes(envelope.ciphertext));
        const handoff = JSON.parse(new TextDecoder().decode(plaintext)) as Handoff;
        new Uint8Array(plaintext).fill(0);
        if (!valid(handoff) || handoff.deviceId !== envelope.deviceId || handoff.expiresAt !== envelope.expiresAt ||
            typeof handoff.sessionId !== 'string' || !handoff.sessionId || handoff.sessionId.length > 16384 ||
            typeof handoff.csrfToken !== 'string' || !handoff.csrfToken || handoff.csrfToken.length > 8192)
          throw Error('Browser authorization does not match this environment.');
        const sync = await fetch('/auth/session/sync', { method: 'POST', credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: handoff.sessionId, csrfToken: handoff.csrfToken }),
          redirect: 'error', signal: AbortSignal.timeout(15000) });
        if (!sync.ok) throw Error('Your desktop account session could not be restored.');
        delete handoff.sessionId; delete handoff.csrfToken;
        // Only this tab retains the short-lived pairing approval through navigation.
        sessionStorage.setItem(pendingKey, JSON.stringify(handoff));
        location.replace('/devices/' + encodeURIComponent(handoff.deviceId) + '?desktopWeb=1');
        return;
      }
      const stored = sessionStorage.getItem(pendingKey);
      sessionStorage.removeItem(pendingKey);
      const handoff = stored && JSON.parse(stored) as Handoff;
      if (!handoff || !valid(handoff) || location.pathname !== '/devices/' + handoff.deviceId)
        throw Error('Run aglit web again.');
      const [{ runtimeAPI }, auth, { authenticateRemoteSurface }, identity] = await Promise.all([
        import('../api/runtime-api'), import('../config/api-auth-storage'),
        import('../utils/remoteSurfaceAuthApi'), import('@aglit-ai/public-api-client/browser-device-identity'),
      ]);
      auth.setRemoteUserEmail(handoff.account);
      sessionStorage.setItem('aglit.desktopWeb.client.v1', JSON.stringify({
        account: handoff.account, clientInstanceId: handoff.clientInstanceId,
      }));
      const who = await fetch('/api/users/me/session-transfer', { credentials: 'include', redirect: 'error',
        signal: AbortSignal.timeout(15000) });
      if (!who.ok) throw Error('The account session is no longer authorized.');
      setMessage('Verifying this browser and establishing encryption…');
      const result = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
        clientInstanceId: handoff.clientInstanceId, authenticatedEmail: handoff.account,
        useSharedClientIdentity: true, logPrefix: '[Desktop web]',
        request: async (body, { requestNonce }) => identity.authenticateRemoteDevicePairing({
          code: handoff.code, binding: { deviceId: handoff.deviceId, authenticatedEmail: handoff.account,
            challengeId: handoff.challengeId, clientInstanceId: handoff.clientInstanceId,
            clientSigningPublicKey: body.signingPublicKey, clientEncryptionPublicKey: body.encryptionPublicKey },
          request: async pairing => {
            if (handoff.expiresAt <= Date.now()) throw Error('Browser authorization expired.');
            const response = await authenticateRemoteSurface({ deviceId: handoff.deviceId,
              includeRemoteSessionToken: false, bootstrapNonce: requestNonce,
              body: { ...body, deviceId: handoff.deviceId, challengeId: handoff.challengeId, pairing } });
            if (!response.ok) throw Error('The computer could not finish browser verification.');
            return response.payload;
          },
        }),
      });
      handoff.code = '';
      if (!result?.bootstrap?.sessionId || !result.bootstrap.sessionToken)
        throw Error('Encrypted browser verification did not complete.');
      const ready = await runtimeAPI.ensureRemoteSessionEncryptionReady({ source: 'desktop-web' });
      if (!ready.ready) throw Error('Encrypted browser connection is unavailable.');
      location.replace('/devices/' + encodeURIComponent(handoff.deviceId));
    })().catch(() => {
      sessionStorage.removeItem(pendingKey);
      setFailed(true); setMessage('Could not finish browser sign-in. Run aglit web again; if it persists, check desktop sign-in and Anywhere Access.');
    });
  }, []);
  return <main className="flex min-h-screen items-center justify-center p-8">
    <div role={failed ? 'alert' : 'status'}><h1 className="text-xl font-semibold">Aglit</h1><p>{message}</p></div>
  </main>;
}
