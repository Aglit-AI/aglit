import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import https from 'node:https';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { isPrivateCustomerProfile } from './customer-host-package';
import { ensureCustomerWindowsPrivateDirectory, runCustomerWindowsVerification } from './customer-windows-guest-custody';

// Reviewed official publisher metadata, never renderer-selected code/media URLs.
export const CUSTOMER_VBOX_WINDOWS = Object.freeze({
  version:'7.2.20', revision:'175154', filename:'VirtualBox-7.2.20-175154-Win.exe',
  url:'https://download.virtualbox.org/virtualbox/7.2.20/VirtualBox-7.2.20-175154-Win.exe',
  sha256:'a81777d2b36380ce042a29e9c554cf032eb46a793f62e3cc82e7411e535c2c26',
});
export const CUSTOMER_WINDOWS_DOWNLOAD_URL = 'https://www.microsoft.com/en-us/software-download/windows11';
// Microsoft's 26H2 English x64 ISO digest, reviewed 2026-10-13. Selection is a
// native OS picker; hashing proves publisher media, not a guest license grant.
export const CUSTOMER_WINDOWS_ISO_SHA256 = 'bd4307df32bc8af33b39ccceb1174aeb345386630f89a2b86c7a4e36b55ea650';
const vendorSignatureScript = String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd() | ConvertFrom-Json
$item=Get-Item -LiteralPath $r.path -Force
if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Regular vendor installer required' }
$sig=Get-AuthenticodeSignature -LiteralPath $r.path
if ($sig.Status -ne 'Valid' -or !$sig.SignerCertificate -or $sig.SignerCertificate.Subject -notmatch '(^|,\s*)O=(Oracle Corporation|"Oracle America, Inc\.")(,|$)') { throw 'Verified Oracle publisher required' }
[Console]::Write('verified')
`;
async function verifyInstaller(file: string): Promise<void> {
  const st = await fs.promises.lstat(file);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 512 * 1024 ** 2 ||
      (await fs.promises.realpath(file)).toLowerCase() !== file.toLowerCase()) throw new Error('Canonical vendor installer required');
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== CUSTOMER_VBOX_WINDOWS.sha256 ||
      await runCustomerWindowsVerification(vendorSignatureScript,{path:file}) !== 'verified') throw new Error('Vendor installer verification failed');
}
/** Private, bounded acquisition. Returns only a verified native launch target. */
export async function acquireCustomerWindowsEngine(deps: {
  profile: string; assertRuntime(): void; assertLive(): Promise<void>; signal: AbortSignal;
  progress?(downloadedBytes: number): void;
}): Promise<string> {
  deps.assertRuntime(); await deps.assertLive();
  if (process.platform !== 'win32' || process.arch !== 'x64' || !isPrivateCustomerProfile(deps.profile)) throw new Error('Private Windows customer runtime required');
  const directory = path.win32.join(deps.profile,'customer-windows-downloads-v1');
  await ensureCustomerWindowsPrivateDirectory(directory);
  const destination = path.win32.join(directory,CUSTOMER_VBOX_WINDOWS.filename);
  if (fs.existsSync(destination)) { await verifyInstaller(destination); return destination; }
  const partial = destination+'.'+randomUUID()+'.partial';
  let partialCreated = false;
  const deadline = setTimeout(() => request.destroy(new Error('Vendor download timed out')),10*60*1000);
  const request = https.get(CUSTOMER_VBOX_WINDOWS.url,{signal:deps.signal},response => {
    // Resolve below: redirects and non-publisher responses are never followed.
    response.pause();
  });
  let response: import('node:http').IncomingMessage;
  try {
    response = await new Promise((resolve,reject) => { request.once('response',resolve); request.once('error',reject); });
    const declared = Number(response.headers['content-length']);
    if (response.statusCode !== 200 || !Number.isSafeInteger(declared) || declared < 1024 ** 2 || declared > 512 * 1024 ** 2) {
      response.destroy(); throw new Error('Official vendor download unavailable');
    }
    let bytes = 0;
    const bounded = new Transform({ transform(chunk, _encoding, done) {
      bytes += chunk.length;
      if (bytes > declared || deps.signal.aborted) return done(new Error('Vendor download cancelled or changed'));
      try { deps.progress?.(bytes); done(null,chunk); } catch { done(new Error('Vendor download progress unavailable')); }
    }});
    const writer = fs.createWriteStream(partial,{flags:'wx'});
    writer.once('open',() => { partialCreated = true; });
    await pipeline(response,bounded,writer,{signal:deps.signal});
    if (bytes !== declared) throw new Error('Incomplete vendor download');
    await deps.assertLive(); await verifyInstaller(partial);
    if (fs.existsSync(destination)) throw new Error('Vendor download completed in another session');
    await fs.promises.rename(partial,destination);
    partialCreated = false;
    return destination;
  } finally {
    clearTimeout(deadline); request.destroy();
    if (partialCreated) {
      const owned = await fs.promises.lstat(partial).catch(() => null);
      if (owned?.isFile() && !owned.isSymbolicLink() && owned.nlink === 1 &&
          (await fs.promises.realpath(partial)).toLowerCase() === partial.toLowerCase()) await fs.promises.unlink(partial);
    }
  }
}
