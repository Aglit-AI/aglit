import { AUTHENTICATION_SECURITY_ICON_SVG, AUTHENTICATION_DIALOG_CSS } from '@aglit-ai/types';
export type OpenPasskeyPage = (url: string) => Promise<void | { close(): void; isCanceled?(): boolean }>;

/** Explicit user gesture avoids popup blocking after an asynchronous OAuth exchange. */
export const openBrowserPasskeyPage: OpenPasskeyPage = async url => {
  if (typeof document === 'undefined') throw new Error('This app needs a passkey browser handler. Update Aglit and try again.');
  const dialog = document.createElement('dialog');
  dialog.className = 'aglit-auth-dialog';
  const styles = document.createElement('style'); styles.textContent = AUTHENTICATION_DIALOG_CSS; dialog.append(styles);
  const icon = document.createElement('div'); icon.className = 'auth-icon'; icon.innerHTML = AUTHENTICATION_SECURITY_ICON_SVG;
  const enrolling = new URL(url).searchParams.get('mode') === 'enroll';
  const title = document.createElement('h2'); title.textContent = enrolling ? 'Enable passkey verification' : 'Verify your passkey';
  const text = document.createElement('p'); text.textContent = enrolling ? 'Create a passkey in your browser, then return here.' : 'Continue in your browser, then return here.';
  const link = document.createElement('a'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = 'Continue';
  link.className = 'auth-primary';
  const cancel = document.createElement('button'); cancel.textContent = 'Cancel';
  cancel.className = 'auth-secondary';
  const actions = document.createElement('div'); actions.className = 'auth-actions'; actions.append(link, cancel);
  let canceled = false;
  dialog.oncancel = () => { canceled = true; };
  cancel.onclick = () => { canceled = true; dialog.close(); };
  dialog.append(icon, title, text, actions); document.body.append(dialog); dialog.showModal();
  return { close: () => dialog.remove(), isCanceled: () => canceled };
};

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
      const result = await fetchImpl(`${url.origin}/api/users/auth/passkeys/complete`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify({ ticket: pending.ticket }), signal,
      });
      if (result.status !== 202) return result;
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    throw new Error('Passkey verification expired. Sign in again.');
  } finally { cleanup?.close(); }
}
