import { createHash, randomInt } from 'node:crypto';
import { getCookie } from 'hono/cookie';
import type { Context } from 'hono';
import { sameSecret } from './providers/oidc';

/**
 * A sign-in started by an app hands its session to that app, so the person must confirm the
 * request before the identity provider opens. The browser that started the request proves it
 * with a cookie. Any other browser needs the short code shown by the requesting app.
 */
export type NativeLoginConfirmation = {
  userCode: string;
  codeAttempts?: number;
  browserBinding?: string;
  browserOrigin?: string;
  computerId?: string;
};
const MAX_CODE_ATTEMPTS = 5;
export const newUserCode = () => String(randomInt(1_000_000)).padStart(6, '0');
export const browserBindingHash = (value: string) => createHash('sha256').update('native-login-browser\0' + value).digest('hex');
export const browserBindingCookie = (origin: URL) => `${origin.protocol === 'https:' ? '__Host-' : ''}aglit_native_start`;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
const requesterName = (pending: NativeLoginConfirmation) => pending.computerId
  ? `Aglit on computer ${pending.computerId}`
  : pending.browserOrigin ? `Aglit in a browser at ${new URL(pending.browserOrigin).host}` : 'The Aglit app on a phone or tablet';

function confirmationPage(c: Context, pending: NativeLoginConfirmation, providerName: string, message = '') {
  // The form post must carry this site's Origin, which "no-referrer" would replace with "null".
  c.header('Referrer-Policy', 'same-origin');
  c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Confirm sign-in | Aglit</title><style>body{font:16px/1.6 system-ui,sans-serif;margin:0;padding:48px 24px;color:#171717;background:#fafafa}main{max-width:400px;margin:8vh auto;padding:28px;background:white;border:1px solid #e5e5e5;border-radius:16px}h1{font-size:24px;line-height:1.25;margin-top:0}label{display:block;margin-top:20px;font-weight:600}input{box-sizing:border-box;width:100%;margin-top:8px;padding:12px;border:1px solid #a3a3a3;border-radius:8px;font:600 24px/1.2 ui-monospace,monospace;letter-spacing:.25em;text-align:center}button{width:100%;margin-top:16px;padding:12px 16px;border:0;border-radius:8px;background:#171717;color:white;font:inherit;cursor:pointer}.device{font-weight:600;overflow-wrap:anywhere}.error{color:#b91c1c}.note{color:#525252;font-size:14px}</style></head><body><main><h1>Confirm sign-in</h1><p class="device">${escapeHtml(requesterName(pending))}</p><p>wants to sign in to Aglit with your ${escapeHtml(providerName)} account.</p>${message ? `<p class="error" role="alert">${escapeHtml(message)}</p>` : ''}<form method="post"><label for="code">Code shown on that device</label><input id="code" name="code" inputmode="numeric" autocomplete="off" maxlength="7" required autofocus><button type="submit">Continue</button></form><p class="note">Continue only if you started this sign-in yourself. If someone sent you this link or code, close this page.</p><p class="note">No code on the device? Update Aglit there and start again.</p></main></body></html>`, message ? 400 : 200);
}

/** Returns a page to show, or null once the request is confirmed. */
export async function confirmNativeLogin(c: Context, input: {
  origin: URL; providerId: string; providerName: string; requestRef: string; pending: NativeLoginConfirmation;
  save(change: { codeAttempts: number; failed?: 'confirmation_failed' }): Promise<void>;
}): Promise<Response | null> {
  const { origin, pending } = input;
  const refuse = (reason: string, status: 400 | 403) => console.warn('[Account auth] Sign-in confirmation refused', {
    reason, status, providerId: input.providerId, requestRef: input.requestRef, computerId: pending.computerId,
  });
  if (c.req.method === 'GET') {
    const proof = getCookie(c, browserBindingCookie(origin));
    if (pending.browserBinding && proof && sameSecret(pending.browserBinding, browserBindingHash(proof))) return null;
    return confirmationPage(c, pending, input.providerName);
  }
  if (c.req.header('Origin') !== origin.origin) {
    refuse('origin_mismatch', 403);
    return c.json({ error: 'invalid_origin' }, 403);
  }
  const body = await c.req.text();
  const code = body.length <= 256 ? (new URLSearchParams(body).get('code') ?? '').replace(/\s/g, '') : '';
  if (/^\d{6}$/.test(code) && sameSecret(pending.userCode, code)) return null;
  const codeAttempts = (pending.codeAttempts ?? 0) + 1;
  const exhausted = codeAttempts >= MAX_CODE_ATTEMPTS;
  await input.save({ codeAttempts, ...(exhausted ? { failed: 'confirmation_failed' as const } : {}) });
  refuse(exhausted ? 'too_many_wrong_codes' : 'wrong_code', 400);
  return confirmationPage(c, pending, input.providerName, exhausted
    ? 'Too many wrong codes. Start sign-in again on the device.'
    : 'That code does not match. Check the code on the device and try again.');
}
