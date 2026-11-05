import { AUTHENTICATION_SECURITY_ICON_SVG, AUTHENTICATION_DIALOG_CSS, ACCOUNT_PASSKEY_WEB_ORIGINS } from '@aglit-ai/types';
export type OpenPasskeyPage = (url: string) => Promise<void | { close(): void; isCanceled?(): boolean }>;

function canVerifyInline(url: string): boolean {
  const origin = new URL(url).origin;
  return origin === location.origin || origin === 'https://console.aglit.ai' &&
    ACCOUNT_PASSKEY_WEB_ORIGINS.some(allowed => allowed === location.origin);
}

/** Web ceremonies stay in the auth dialog; native clients provide a browser opener. */
export const openBrowserPasskeyPage: OpenPasskeyPage = async url => {
  if (typeof document === 'undefined') throw new Error('This app needs a passkey browser handler. Update Aglit and try again.');
  const dialog = document.createElement('dialog');
  dialog.className = 'aglit-auth-dialog';
  const styles = document.createElement('style'); styles.textContent = AUTHENTICATION_DIALOG_CSS; dialog.append(styles);
  const icon = document.createElement('div'); icon.className = 'auth-icon'; icon.innerHTML = AUTHENTICATION_SECURITY_ICON_SVG;
  const enrolling = new URL(url).searchParams.get('mode') === 'enroll';
  const title = document.createElement('h2'); title.textContent = enrolling ? 'Enable passkey verification' : 'Verify your passkey';
  const text = document.createElement('p'); text.textContent = enrolling ? 'Create a passkey to protect your Aglit account.' : 'Use your passkey to finish signing in.';
  const inline = canVerifyInline(url);
  const link = document.createElement(inline ? 'button' : 'a');
  if (link instanceof HTMLButtonElement) link.type = 'button';
  if (link instanceof HTMLAnchorElement) { link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; }
  link.textContent = 'Continue';
  if (!inline) text.textContent = 'Continue in your browser to verify your passkey.';
  link.className = 'auth-primary';
  const cancel = document.createElement('button'); cancel.textContent = 'Cancel';
  cancel.className = 'auth-secondary';
  const actions = document.createElement('div'); actions.className = 'auth-actions'; actions.append(link, cancel);
  let canceled = false;
  const controller = new AbortController();
  if (link instanceof HTMLButtonElement) link.onclick = async () => {
    link.disabled = true;
    text.textContent = enrolling ? 'Follow your browser’s prompt to create a passkey.' : 'Confirm with your passkey to continue.';
    try {
      const verified = await runBrowserPasskeyCeremony(url, controller.signal);
      if (!verified) {
        // Existing console-scoped credentials retain their original RP until replaced.
        const fallback = document.createElement('a');
        fallback.href = url; fallback.target = '_blank'; fallback.rel = 'noopener noreferrer';
        fallback.className = 'auth-primary'; fallback.textContent = 'Continue';
        actions.prepend(fallback); link.hidden = true;
        text.textContent = 'Continue in your browser to use this existing passkey.';
        return;
      }
      text.textContent = enrolling ? 'Passkey enabled.' : 'Verified. Signing you in…';
      link.hidden = true;
    } catch (error) {
      if (canceled) return;
      text.textContent = error instanceof Error && error.name === 'NotAllowedError'
        ? 'Verification was canceled. Try again when you’re ready.'
        : error instanceof Error ? error.message : 'Unable to verify your passkey.';
      link.disabled = false;
      link.textContent = 'Try again';
    }
  };
  dialog.oncancel = () => { canceled = true; controller.abort(); };
  cancel.onclick = () => { canceled = true; controller.abort(); dialog.close(); };
  dialog.append(icon, title, text, actions); document.body.append(dialog); dialog.showModal();
  if (inline && !enrolling) link.click();
  return { close: () => { controller.abort(); dialog.remove(); }, isCanceled: () => canceled };
};

async function runBrowserPasskeyCeremony(url: string, signal: AbortSignal): Promise<boolean> {
  const target = new URL(url);
  if (!canVerifyInline(url)) throw new Error('Open Aglit on the authentication domain to use your passkey.');
  if (!isSecureContext || !navigator.credentials) throw new Error('This browser does not support passkeys.');
  const ticket = target.hash.slice(1);
  const paths = {
    options: '/api/users/auth/passkeys/options',
    verify: '/api/users/auth/passkeys/verify',
  } as const;
  const call = async (action: keyof typeof paths, extra = {}) => {
    const result = await fetch(new URL(paths[action], target.origin).toString(), {
      method: 'POST', credentials: 'omit', signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket, ...extra }),
    });
    const data = await result.json();
    if (!result.ok) throw new Error(data.error || 'Unable to verify your passkey.');
    return data;
  };
  const decode = (value: string): ArrayBuffer => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)).buffer;
  const encode = (value: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const { mode, options } = await call('options');
  const rpID = mode === 'enroll' ? options.rp?.id : options.rpId;
  if (typeof rpID !== 'string') throw new Error('Invalid passkey relying party.');
  if (location.hostname !== rpID && !location.hostname.endsWith('.' + rpID)) {
    if (target.origin === location.origin) throw new Error('Passkey domain does not match this page.');
    return false;
  }
  options.challenge = decode(options.challenge);
  let credential: PublicKeyCredential | null;
  if (mode === 'enroll') {
    options.user.id = decode(options.user.id);
    options.excludeCredentials = options.excludeCredentials.map((item: { id: string }) => ({ ...item, id: decode(item.id) }));
    credential = await navigator.credentials.create({ publicKey: options, signal }) as PublicKeyCredential | null;
  } else {
    options.allowCredentials = options.allowCredentials.map((item: { id: string }) => ({ ...item, id: decode(item.id) }));
    credential = await navigator.credentials.get({ publicKey: options, signal }) as PublicKeyCredential | null;
  }
  if (!credential) throw new Error('Passkey verification was canceled.');
  const response: Record<string, unknown> = { clientDataJSON: encode(credential.response.clientDataJSON) };
  if (mode === 'enroll') {
    const registration = credential.response as AuthenticatorAttestationResponse;
    response.attestationObject = encode(registration.attestationObject);
    response.transports = registration.getTransports?.() || [];
  } else {
    const assertion = credential.response as AuthenticatorAssertionResponse;
    response.authenticatorData = encode(assertion.authenticatorData);
    response.signature = encode(assertion.signature);
    response.userHandle = assertion.userHandle ? encode(assertion.userHandle) : null;
  }
  await call('verify', { credential: {
    id: credential.id, rawId: encode(credential.rawId), type: credential.type, response,
    clientExtensionResults: credential.getClientExtensionResults(), authenticatorAttachment: credential.authenticatorAttachment,
  } });
  return true;
}

/** Browser ticket cannot retrieve credentials; the originating app alone holds the poll secret. */
export async function completePasskeyLogin(
  response: Response, requestUrl: string, openPage: OpenPasskeyPage = openBrowserPasskeyPage,
  fetchImpl: typeof fetch = fetch, signal?: AbortSignal
): Promise<Response> {
  if (response.status !== 428) return response;
  const pending = await response.clone().json().catch(() => null);
  if (pending?.code !== 'passkey_required' || typeof pending.verificationUrl !== 'string' || typeof pending.ticket !== 'string') return response;
  const requestOrigin = new URL(requestUrl, typeof location === 'undefined' ? undefined : location.href).origin;
  const url = new URL(pending.verificationUrl);
  if (url.origin !== requestOrigin || url.pathname !== '/api/users/auth/passkeys/page' ||
      (url.protocol !== 'https:' && !['localhost', '127.0.0.1', 'app.localhost'].includes(url.hostname)))
    throw new Error('Invalid passkey verification origin.');
  const cleanup = await openPage(url.href);
  const deadline = Date.now() + Math.min(600, Math.max(1, Number(pending.expiresIn) || 300)) * 1000;
  try {
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      if (cleanup?.isCanceled?.()) throw new Error('Passkey verification canceled.');
      const result = await fetchImpl(new URL('/api/users/auth/passkeys/complete', url.origin).toString(), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify({ ticket: pending.ticket }), signal,
      });
      if (result.status !== 202) return result;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    throw new Error('Passkey verification expired. Sign in again.');
  } finally { cleanup?.close(); }
}
