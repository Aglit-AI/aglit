import {isNativeCustomerFactoryActivation} from './customer-mac-guest-authority';
import {isManagedMacGuestActivation} from './customer-managed-mac-adoption';
import { spawn } from 'node:child_process';
import { app } from 'electron';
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
  // macOS stat(1) on /dev/fd/N describes its devfs entry (including mode 0400),
  // not the opened credential inode. Use the system Perl's actual fstat instead.
  const factory=isNativeCustomerFactoryActivation(activation);
  const source=activation.sourceDevelopment;
  if(source){
    if(app.isPackaged||process.env.NODE_ENV!=='development'||!activation.ownedVm)
      throw Error('Original unpackaged source guest required');
    await source.assertOriginal();
  }
  if(activation.ownedVm&&!factory&&!source&&!isManagedMacGuestActivation(activation))
    throw Error('Original native guest capability required');
  await activation.assertLive();
  const command = String.raw`/usr/bin/perl -e '
use strict; use warnings;
use Fcntl qw(O_RDONLY O_NOFOLLOW S_ISREG);
use Time::HiRes qw(stat lstat);
my $file = "$ENV{HOME}/Library/Application Support/${factory||source?'Aglit Customer Guest/profile':'Aglit AI'}/ipc/sdk-ipc.json";
sub stamp { return join(":", @_[0,1,2,3,4,5,7], sprintf("%.9f:%.9f", $_[9], $_[10])); }
sub admitted {
  return @_ == 13 && S_ISREG($_[2]) && ($_[2] & 07777) == 0600 &&
    $_[3] == 1 && $_[4] == $< && $_[7] > 0 && $_[7] <= 16384;
}
my @named = lstat($file); admitted(@named) or die "Credential custody required";
sysopen(my $held, $file, O_RDONLY | O_NOFOLLOW) or die "Credential open failed";
my @opened = stat($held);
admitted(@opened) && stamp(@opened) eq stamp(@named) or die "Credential changed";
my $bytes = "";
while (1) {
  my $count = sysread($held, my $chunk, 4096);
  defined($count) or die "Credential read failed";
  last if $count == 0;
  $bytes .= $chunk; length($bytes) <= 16384 or die "Credential exceeded limit";
}
length($bytes) == $opened[7] && stamp(stat($held)) eq stamp(@opened) &&
  stamp(lstat($file)) eq stamp(@opened) or die "Credential changed";
print $bytes or die "Credential output failed";
close($held) or die "Credential close failed";
'`;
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
    await source?.assertOriginal();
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
