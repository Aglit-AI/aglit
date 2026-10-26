import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { windowsInstallerMedia as media } from '../../host-setup-shared/src/contracts/customer-computer-setup';
import { isPrivateCustomerProfile } from './customer-host-package';
import { ensureCustomerWindowsPrivateDirectory } from './customer-windows-guest-custody';
import { customerMiniComputerRoot } from './customer-mini-computers';
import {verifyWindowsIso,readRememberedWindowsIso,rememberWindowsIso,readOwnedWindowsIsoMedia} from './customer-windows-iso-cache.cjs';
import {assertCustomerWindowsIsoOwner} from './customer-windows-iso-owner';

const isoPin=Object.freeze({sha256:media.sha256,bytes:media.bytes});
export interface CustomerWindowsIsoDownload {
  url:URL;
  fetch(url:URL,init:{signal:AbortSignal;redirect:'manual';headers:Record<string,string>}):Promise<Response>;
  close():Promise<void>;
}

const unavailable = () => Error('Microsoft needs confirmation before downloading Windows. Continue with Microsoft inside Aglit, or choose Use downloaded Windows.');
async function json(url: URL, signal: AbortSignal): Promise<any> {
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), redirect: 'error' });
  if (!response.ok || !response.body) throw unavailable();
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of response.body) { bytes += chunk.byteLength; if (bytes > 1024 ** 2) { await response.body.cancel().catch(() => {}); throw unavailable(); } chunks.push(Buffer.from(chunk)); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function admitDownloadUrl(value: unknown): URL {
  if (typeof value !== 'string' || value.length > 8192) throw unavailable();
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || (url.port && url.port !== '443') ||
      !(media.downloadHosts as readonly string[]).includes(url.hostname) || !url.pathname.toLowerCase().endsWith('.iso')) throw unavailable();
  return url;
}
async function officialLink(signal: AbortSignal): Promise<URL> {
  const query = { profile: media.profile, ProductEditionId: media.edition, Locale: media.locale, sessionID: randomUUID() };
  const request = (action: string, extra: Record<string, string> = {}) => {
    const url = new URL(action, media.endpoint); url.search = new URLSearchParams({ ...query, ...extra }).toString(); return json(url, signal);
  };
  const languages = await request('getskuinformationbyproductedition');
  if (languages?.ValidationContainer?.Errors?.length || !Array.isArray(languages?.Skus) || languages.Skus.length > 100) throw unavailable();
  const english = languages.Skus.filter((sku: any) => sku?.Language === media.language && typeof sku.Id === 'string' && /^[0-9]{1,10}$/.test(sku.Id));
  if (english.length !== 1) throw unavailable();
  const links = await request('GetProductDownloadLinksBySku', { SKU: english[0].Id });
  if (links?.Errors?.length || !Array.isArray(links?.ProductDownloadOptions) || links.ProductDownloadOptions.length > 10) throw unavailable();
  // Microsoft's own download renderer maps 1 / IsoX64 to the x64 ISO.
  const downloads = links.ProductDownloadOptions.filter((item: any) =>
    item?.DownloadType === 1 || item?.DownloadType === '1' ||
    typeof item?.DownloadType === 'string' && item.DownloadType.toLowerCase() === 'isox64');
  if (downloads.length !== 1) throw unavailable();
  return admitDownloadUrl(downloads[0].Uri);
}
async function regular(file: string): Promise<fs.Stats> {
  const st = await fs.promises.lstat(file);
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > media.maximumBytes ||
      (await fs.promises.realpath(file)).toLowerCase() !== file.toLowerCase()) throw Error('Original private Windows download required');
  return st;
}
async function verified(file: string, signal: AbortSignal) {
  const before = await regular(file);
  if (before.size < media.minimumBytes) throw Error('Complete Windows installer required');
  await assertCustomerWindowsIsoOwner(file);
  await verifyWindowsIso(file,isoPin,signal);
}

/** Remember only the current native owner's verified public picker selection.
 * It does not accept Windows terms or allocate/adopt a computer. */
export async function rememberCustomerWindowsIso(deps:{profile:string;file:string;assertRuntime():void;assertLive():Promise<void>;signal:AbortSignal}):Promise<string>{
  deps.assertRuntime();await deps.assertLive();
  const root=customerMiniComputerRoot(deps.profile);
  if(process.platform!=='win32'||!isPrivateCustomerProfile(root))throw Error('Original private Windows download owner required');
  const directory=path.join(root,'customer-windows-downloads-v1');await ensureCustomerWindowsPrivateDirectory(directory);
  await assertCustomerWindowsIsoOwner(deps.file);
  return rememberWindowsIso(directory,deps.file,isoPin,deps.signal,async()=>{deps.assertRuntime();await deps.assertLive();});
}

/** Official media only. Completed media is shared by this native owner's mini
 * computers; each VM still receives independent custody and an installation copy.
 * Interrupted downloads resume and never replace a VM or an unverified ISO. */
export async function acquireCustomerWindowsIso(deps: {
  profile: string; assertRuntime(): void; assertLive(): Promise<void>; signal: AbortSignal; progress?(bytes: number): void;
  download?(signal:AbortSignal):Promise<CustomerWindowsIsoDownload>;
}): Promise<string> {
  deps.assertRuntime(); await deps.assertLive();
  const root = customerMiniComputerRoot(deps.profile), directory = path.join(root, 'customer-windows-downloads-v1');
  if (process.platform !== 'win32' || !isPrivateCustomerProfile(root)) throw Error('Original private Windows download owner required');
  await ensureCustomerWindowsPrivateDirectory(directory);
  const destination = path.join(directory, media.sha256 + '.iso'), partial = destination + '.partial', lockFile = destination + '.lock';
  if (fs.existsSync(destination)) { await verified(destination, deps.signal); await deps.assertLive(); return destination; }
  const remembered=await readRememberedWindowsIso(directory,isoPin,deps.signal,assertCustomerWindowsIsoOwner);
  if(remembered){deps.assertRuntime();await deps.assertLive();return remembered;}
  for(const profile of new Set([deps.profile,root])){
    const parent=path.join(profile,'customer-windows-openvmm-v1');
    if(!isPrivateCustomerProfile(profile)||!isPrivateCustomerProfile(parent))continue;
    const selected=await readOwnedWindowsIsoMedia(path.join(parent,'media.json'),isoPin,deps.signal,assertCustomerWindowsIsoOwner);
    if(selected)return rememberWindowsIso(directory,selected,isoPin,deps.signal,async()=>{deps.assertRuntime();await deps.assertLive();});
  }
  // A first computer may have used an official ISO chosen in the file picker.
  // Reuse only that owner's exact pinned public media; never inspect VM disks.
  const retainedRoot=path.join(root,'customer-windows-hyperv-v1'),retained=path.join(retainedRoot,'installation.iso');
  if(fs.existsSync(retained)&&isPrivateCustomerProfile(retainedRoot)){
    let admitted=false;try{await verified(retained,deps.signal);admitted=true;}catch(error){if(deps.signal.aborted||!(error instanceof Error)||error.message!=='Windows installation media changed')throw error;}
    if(admitted){await deps.assertLive();return retained;}
  }
  const lock = fs.openSync(lockFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  let download:CustomerWindowsIsoDownload|undefined;
  try {
    const offset = fs.existsSync(partial) ? (await regular(partial)).size : 0;
    if (offset >= media.minimumBytes) {
      let complete = false;
      try { await verified(partial, deps.signal); complete = true; }
      catch (error) { if (deps.signal.aborted || !(error instanceof Error) || error.message !== 'Windows installation media changed') throw error; }
      if (complete) {
        await deps.assertLive();
        if (fs.existsSync(destination)) throw Error('Windows download completed in another session');
        await fs.promises.rename(partial, destination); return destination;
      }
    }
    download=await deps.download?.(deps.signal);
    let url = download?admitDownloadUrl(download.url.href):await officialLink(deps.signal), response: Response | undefined;
    const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(60 * 60 * 1000)]);
    for (let hop = 0; hop < 4; hop++) {
      const init={signal,redirect:'manual' as const,headers:offset?{Range:`bytes=${offset}-`}:{} as Record<string,string>};
      response = download?await download.fetch(url,init):await fetch(url,init);
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location'); await response.body?.cancel();
      url = admitDownloadUrl(location ? new URL(location, url).href : null); response = undefined;
    }
    if (!response?.body || response.status !== (offset ? 206 : 200)) { await response?.body?.cancel(); throw unavailable(); }
    try {
      const length = Number(response.headers.get('content-length')), total = offset + length;
      if (!Number.isSafeInteger(length) || length <= 0 || total !== media.bytes ||
          (offset && response.headers.get('content-range') !== `bytes ${offset}-${total - 1}/${total}`)) throw Error('Bounded official Windows installer required');
      const capacity = await fs.promises.statfs(directory);
      if (capacity.bavail * capacity.bsize < length + 32 * 1024 ** 3) throw Error('More storage is needed to download Windows');
      let bytes = offset;
      const bounded = new Transform({ transform(chunk, _encoding, done) {
        bytes += chunk.length;
        if (bytes > total) return done(Error('Windows installer exceeds its declared size'));
        try { deps.progress?.(bytes); done(null, chunk); } catch { done(Error('Windows download owner changed')); }
      } });
      const fd = fs.openSync(partial, offset ? fs.constants.O_WRONLY | fs.constants.O_APPEND : fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
      await pipeline(Readable.fromWeb(response.body as any), bounded, fs.createWriteStream(partial, { fd }), { signal });
      if (bytes !== total) throw Error('Incomplete Windows installer download');
    } finally { await response.body.cancel().catch(() => {}); }
    await verified(partial, deps.signal); await deps.assertLive();
    if (fs.existsSync(destination)) throw Error('Windows download completed in another session');
    await fs.promises.rename(partial, destination);
    return destination;
  } finally {
    try{await download?.close();}finally{
      const held = fs.fstatSync(lock); fs.closeSync(lock);
      const named = fs.lstatSync(lockFile);
      if (held.dev === named.dev && held.ino === named.ino && !named.isSymbolicLink()) fs.unlinkSync(lockFile);
    }
  }
}
