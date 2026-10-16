import { spawn } from 'node:child_process';
import type { IncomingHttpHeaders } from 'node:http';
import { managedViewerSdkSecured } from '../src/managed-viewer-route-policy';
import type { CustomerGuestActivation } from './customer-mac-guest-provisioning';

// Main-only fresh/managed guest SDK state. The renderer receives only its random local proxy capability,
// never the guest SDK token, profile, employee OAuth or provider credentials.
const grants = new WeakMap<CustomerGuestActivation, { token: Buffer; expiresAt: number }>();
export function closeManagedViewerAuthorization(activation: CustomerGuestActivation): void {
  const grant = grants.get(activation); grant?.token.fill(0); grants.delete(activation);
}
export function assertManagedViewerAuthorizationLive(activation: CustomerGuestActivation): void {
  const grant = grants.get(activation);
  if (grant && Date.now() >= grant.expiresAt) throw new Error('Managed desktop view expired; reconnect to renew');
}

/** Called only after the original activation's native enrollment and admitted
 * transport: fresh native custody/publisher proof or managed live device-key proof.
 * The existing guest owner authorizes SDK operations with its ordinary native SDK
 * credential; no roles, device IDs or health responses substitute for that proof. */
export async function openCustomerViewerAuthorization(activation: CustomerGuestActivation,
  sshArgs: readonly string[], destination: string, signal: AbortSignal): Promise<void> {
  const command = String.raw`set -eu
f="$HOME/Library/Application Support/Aglit AI/ipc/sdk-ipc.json"
test -f "$f"; test ! -L "$f"
test "$(/usr/bin/stat -f %u "$f")" = "$(/usr/bin/id -u)"
test "$(/usr/bin/stat -f %Lp "$f")" = 600
test "$(/usr/bin/stat -f %l "$f")" = 1
test "$(/usr/bin/stat -f %z "$f")" -le 16384
# Hold the actual regular credential inode through decoding; named/held custody
# must still agree before any credential bytes enter this private SSH stream.
exec 9<"$f"
test "$(/usr/bin/stat -Lf %u /dev/fd/9)" = "$(/usr/bin/id -u)"
test "$(/usr/bin/stat -Lf %Lp /dev/fd/9)" = 600
test "$(/usr/bin/stat -Lf %l /dev/fd/9)" = 1
test "$(/usr/bin/stat -Lf %z /dev/fd/9)" -gt 0
test "$(/usr/bin/stat -Lf %z /dev/fd/9)" -le 16384
test "$(/usr/bin/stat -Lf %HT /dev/fd/9)" = 'Regular File'
stamp=$(/usr/bin/stat -Lf '%d:%i:%u:%p:%l:%z:%.9Fm:%.9Fc' /dev/fd/9)
test "$stamp" = "$(/usr/bin/stat -f '%d:%i:%u:%p:%l:%z:%.9Fm:%.9Fc' "$f")"
value=$(/usr/bin/plutil -convert json -o - /dev/fd/9)
test ! -L "$f"
test "$stamp" = "$(/usr/bin/stat -Lf '%d:%i:%u:%p:%l:%z:%.9Fm:%.9Fc' /dev/fd/9)"
test "$stamp" = "$(/usr/bin/stat -f '%d:%i:%u:%p:%l:%z:%.9Fm:%.9Fc' "$f")"
printf '%s' "$value"
exec 9<&-`;
  const token = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn('/usr/bin/ssh', [...sshArgs, destination, command], { stdio: ['ignore','pipe','ignore'], signal });
    const chunks: Buffer[] = []; let length = 0;
    const deadline = setTimeout(() => child.kill(), 12000);
    child.stdout.on('data', (chunk: Buffer) => { length += chunk.length; if (length > 16384) child.kill(); else chunks.push(Buffer.from(chunk)); chunk.fill(0); });
    child.once('error', () => { clearTimeout(deadline); for (const chunk of chunks) chunk.fill(0); reject(new Error('Guest local viewer credential unavailable')); });
    child.once('close', code => {
      clearTimeout(deadline); const bytes = Buffer.concat(chunks); for (const chunk of chunks) chunk.fill(0);
      try {
        if (code !== 0 || signal.aborted || length > 16384) throw new Error();
        const config = JSON.parse(bytes.toString('utf8'));
        const endpoint = new URL(config.httpBaseUrl);
        if (endpoint.protocol !== 'http:' || !['127.0.0.1','localhost'].includes(endpoint.hostname) ||
            Number(endpoint.port) !== activation.options.guestApiPort || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || endpoint.username || endpoint.password ||
            typeof config.token !== 'string' || !/^[A-Za-z0-9._~-]{16,8190}$/.test(config.token)) throw new Error();
        const token = Buffer.from(config.token); bytes.fill(0); resolve(token);
      } catch { bytes.fill(0); reject(new Error('Guest local viewer credential unavailable')); }
    });
  });
  try {
    await activation.assertLive(); if (signal.aborted) throw new Error('Managed view cancelled');
    closeManagedViewerAuthorization(activation);
    grants.set(activation, { token, expiresAt: Date.now() + 15 * 60 * 1000 });
  } catch (error) { token.fill(0); throw error; }
}

/** Inject only for canonical local SDK-secured operations. OAuth/public/remote
 * routes retain their own authentication; unknown routes never receive a token. */
export function customerViewerRequestHeaders(activation: CustomerGuestActivation,
  method: string, target: string, input: IncomingHttpHeaders): IncomingHttpHeaders {
  const headers = { ...input };
  delete headers['x-aglit-sdk-authorization'];
  const grant = grants.get(activation);
  if (!grant || Date.now() >= grant.expiresAt || !target.startsWith('/') || target.startsWith('//')) return headers;
  let url: URL;
  try { url = new URL(target, 'http://127.0.0.1'); } catch { return headers; }
  if (url.pathname.startsWith('/remote-access/')) return headers;
  if (managedViewerSdkSecured(method, url.pathname))
    headers['x-aglit-sdk-authorization'] = grant.token.toString('utf8');
  return headers;
}

/** Strict active proxy lease; never used to admit an unenrolled activation. */
export function assertCustomerViewerAuthorizationLive(activation:CustomerGuestActivation):void {
  const grant=grants.get(activation);
  if(!grant||Date.now()>=grant.expiresAt)throw new Error('Original guest viewer authorization unavailable');
}
// Compatibility names preserve the original managed authority integration.
export const openManagedViewerAuthorization=openCustomerViewerAuthorization;
export const managedViewerRequestHeaders=customerViewerRequestHeaders;
