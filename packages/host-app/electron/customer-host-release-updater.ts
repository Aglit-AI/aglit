import fs from 'node:fs';
import path from 'node:path';
import { createPublicReleaseSelection } from '../../../scripts/deploy/public-release-selection.cjs';
import {generationPrivateRead} from './customer-host-generation-native';
import {parseHostGenerationTicket} from './customer-host-generation-contract';
import { createHash, randomUUID } from 'node:crypto';
import { assetNames, releaseAssetNames, parseReceipt, updater, publicReleaseUrl, type ReleaseReceipt } from '../../../scripts/deploy/github-package-contract.cjs';
import { writePublicUpdatePollEvent } from '../../../scripts/deploy/public-update-poll-journal.cjs';

export const HOST_RELEASE_REPO = 'https://github.com/Aglit-AI/host-app-release';
const configuredReleaseRepo = process.env.AGLIT_PUBLIC_RELEASE_URL;
const releaseRepository = () => publicReleaseUrl('host-app', configuredReleaseRepo);
const MAX_METADATA_BYTES = 5 * 1024 * 1024;
// Reviewed decimal reserve applies to new allocation, never existing checksum reads.
const DOWNLOAD_RESERVE_BYTES=10_000_000_000;
function downloadCapacity(directory:string,additional:number){
  const stat=fs.statfsSync(directory),free=stat.bavail*stat.bsize;
  if(!Number.isSafeInteger(additional)||additional<0||!Number.isSafeInteger(free)||free<DOWNLOAD_RESERVE_BYTES+additional)throw Error('Host update download capacity unavailable');
}
type Asset = { name: string; size: number; browser_download_url: string; digest?: string };
type Release = { tag_name: string; draft: boolean; prerelease: boolean; name?: string; published_at?: string; assets: Asset[] };

// Only public headers are sent, including across GitHub's download redirects.
async function text(url: string, maximum = MAX_METADATA_BYTES): Promise<string> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json, application/octet-stream', 'User-Agent': 'Aglit-Host-Updater' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok || !response.body) throw Object.assign(new Error(`Public host release lookup failed: HTTP ${response.status}`), { status: response.status });
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) throw new Error('Public host release metadata exceeds size limit.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function completeHostRelease(value: unknown, platform: 'mac' | 'win'): value is Release {
  if (!value || typeof value !== 'object') return false;
  const release = value as Release;
  if (release.draft !== false || release.prerelease !== false || !/^v\d+\.\d+\.\d+$/.test(release.tag_name) || !Array.isArray(release.assets)) return false;
  const version = release.tag_name.slice(1);
  if (!version.split('.').every(part => Number.isSafeInteger(Number(part)) && Number(part) <= 65535)) return false;
  const required = releaseAssetNames(version, platform, 'host-app');
  const allowed = new Set([...required, ...releaseAssetNames(version, platform === 'mac' ? 'win' : 'mac', 'host-app')]);
  const names = release.assets.map(asset => asset?.name);
  return new Set(names).size === names.length && names.every(name => allowed.has(name)) && required.every(name => names.includes(name));
}

export function hostReleaseAssetUrl(version: string, name: string, repository = releaseRepository()): string {
  if (!/^\d+\.\d+\.\d+$/.test(version) || ![...releaseAssetNames(version, 'mac', 'host-app'), ...releaseAssetNames(version, 'win', 'host-app')].includes(name)) throw new Error('Invalid public host release asset.');
  return `${publicReleaseUrl('host-app', repository)}/releases/download/v${version}/${name}`;
}

async function releaseFromReceipt(receipt: ReleaseReceipt, platform: 'mac' | 'win', release?: Release, repository = releaseRepository()) {
  const version = receipt.version;
  if (receipt.package !== 'host-app' || receipt.platform !== platform || !version.split('.').every(part => Number.isSafeInteger(Number(part)) && Number(part) <= 65535) || release && release.tag_name !== `v${version}`) throw new Error('Public host receipt does not match its release.');
  const assets = receipt.assets.map(row => {
    const url = hostReleaseAssetUrl(version, row.name, repository);
    if (release) {
      const published = release.assets.find(asset => asset.name === row.name);
      if (!published || published.browser_download_url !== url || published.size !== row.size || published.digest && published.digest !== `sha256:${row.sha256}`) throw new Error('Public host asset does not match its inspection receipt.');
    }
    return { name: row.name, url, size: row.size, contentType: 'application/octet-stream' };
  });
  const manifestName = platform === 'mac' ? 'latest-mac.yml' : 'latest.yml';
  const manifestUrl = hostReleaseAssetUrl(version, manifestName, repository);
  if (await text(manifestUrl, 64 * 1024) !== updater(receipt)) throw new Error('Public host update manifest does not match its inspection receipt.');
  const primary = assets.find(asset => asset.name === assetNames(version, platform, 'host-app')[0])!;
  return {
    receipt,
    feedUrl: `${repository}/releases/download/v${version}`,
    metadata: {
      success: true, platform, repo: repository.slice('https://github.com/'.length), tagName: `v${version}`,
      releaseName: release?.name ?? null, publishedAt: release?.published_at ?? null,
      releasePageUrl: `${repository}/releases/tag/v${version}`,
      downloadUrl: primary.url, assetName: primary.name, assetSizeBytes: primary.size,
      assetContentType: primary.contentType, manifestName, manifestUrl,
      assetNames: releaseAssetNames(version, platform, 'host-app'), assets,
    },
  };
}

export async function publicHostRelease(platform: 'mac' | 'win', selectedRepository = releaseRepository()) {
  const repository = publicReleaseUrl('host-app', selectedRepository);
  // Normal polls use public download/CDN URLs, not GitHub's unauthenticated REST quota.
  // A latest release from the other OS can lack this receipt; only that 404
  // falls back to the existing bounded per-platform release inventory lookup.
  let latest: string;
  try {
    latest = await text(`${repository}/releases/latest/download/github-release-${platform}.json`, 64 * 1024);
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
    const values: unknown = JSON.parse(await text(`https://api.github.com/repos/${repository.slice('https://github.com/'.length)}/releases?per_page=20`));
    if (!Array.isArray(values) || values.length > 20) throw new Error('Invalid public host release list.');
    const releases = values.filter((value): value is Release => completeHostRelease(value, platform));
    releases.sort((a, b) => {
      const left = a.tag_name.slice(1).split('.').map(Number), right = b.tag_name.slice(1).split('.').map(Number);
      for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return right[i] - left[i];
      return 0;
    });
    const release = releases[0];
    if (!release) throw new Error(`No complete public host release for ${platform}.`);
    const version = release.tag_name.slice(1);
    const receipt = parseReceipt(JSON.parse(await text(hostReleaseAssetUrl(version, `github-release-${platform}.json`, repository), 64 * 1024)));
    return releaseFromReceipt(receipt, platform, release, repository);
  }
  return releaseFromReceipt(parseReceipt(JSON.parse(latest)), platform, undefined, repository);
}

export const HOST_UPDATE_INTERVAL_MS = 5 * 60 * 1000;
export type HostReleaseStatus = { phase:'checking'|'current'|'downloading'|'ready'|'pending'|'applying'|'unsupported'|'unavailable'; version?:string };

// Verified downloads remain pending until the main-owned native installer admits an idle update.
export function startHostReleasePolling(deps:{
  profile:string; version:string; sourceCommit?:string; platform:'mac'|'win'; assertOwner():void|Promise<void>;
  status(value:HostReleaseStatus):void;
  apply?(update:{receipt:ReleaseReceipt;file:string;repository:string}):Promise<'busy'|'unsupported'|'applying'>;
}) {
  if(!/^\d+\.\d+\.\d+$/.test(deps.version))throw Error('Installed Host version required');
  const selectedRepository=createPublicReleaseSelection('host-app',configuredReleaseRepo,()=>deps.profile);
  const stopped=new AbortController();
  let active=false, verified:{key:string;file:string;stamp:string;receipt:ReleaseReceipt}|undefined;
  const stamp=(stat:fs.Stats)=>[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
  const report=(value:HostReleaseStatus)=>{if(!stopped.signal.aborted)deps.status(value);};
  async function directory(file:string) {
    try { await fs.promises.mkdir(file,{mode:0o700}); } catch(error) { if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error; }
    const stat=await fs.promises.lstat(file),real=await fs.promises.realpath(file);
    if(!stat.isDirectory()||stat.isSymbolicLink()||(process.platform==='win32'?real.toLowerCase()!==file.toLowerCase():real!==file)||
      process.platform!=='win32'&&(stat.uid!==process.getuid?.()||(stat.mode&0o077)!==0))throw Error('Private update cache required');
  }
  async function verify(file:string,asset:ReleaseReceipt['assets'][number]) {
    const before=await fs.promises.lstat(file),sha256=createHash('sha256'),sha512=createHash('sha512');
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size!==asset.size)throw Error('Cached Host bytes differ');
    for await(const bytes of fs.createReadStream(file)){sha256.update(bytes);sha512.update(bytes);}
    const after=await fs.promises.lstat(file);
    if(before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||
      sha256.digest('hex')!==asset.sha256||sha512.digest('base64')!==asset.sha512)throw Error('Cached Host bytes differ');
  }
  async function cache(receipt:ReleaseReceipt) {
    if(stopped.signal.aborted)throw Error('Host update fetch stopped');
    const asset=receipt.assets.find(row=>row.name.endsWith('.zip'));if(!asset)throw Error('Public Host update ZIP required');const key=JSON.stringify(receipt);
    if(verified?.key===key){const stat=await fs.promises.lstat(verified.file).catch(()=>undefined);if(stat?.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stamp(stat)===verified.stamp)return;}
    if(asset.size>4*1024**3)throw Error('Host update exceeds size limit');
    const root=path.join(deps.profile,selectedRepository()===HOST_RELEASE_REPO?'public-host-updates':'public-host-updates-canary'),release=path.join(root,'v'+receipt.version);
    await directory(root);await directory(release);
    const file=path.join(release,asset.name),record=path.join(release,'github-release-'+deps.platform+'.json');
    const bytes=JSON.stringify(receipt)+'\n';
    try { const stat=await fs.promises.lstat(record);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>65536)throw Error('Private Host receipt required');if(await fs.promises.readFile(record,'utf8')!==bytes)throw Error('Published Host receipt changed'); }
    catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    try { await verify(file,asset); }
    catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
      downloadCapacity(release,asset.size);
      const partial=path.join(release,'.download-'+randomUUID());
      try {
        const response=await fetch(hostReleaseAssetUrl(receipt.version,asset.name,selectedRepository()),{
          headers:{Accept:'application/octet-stream','User-Agent':'Aglit-Host-Updater'},
          signal:AbortSignal.any([stopped.signal,AbortSignal.timeout(15*60*1000)]),
        });
        if(!response.ok||!response.body)throw Error('Public Host download unavailable');
        const reader=response.body.getReader(),output=await fs.promises.open(partial,'wx',0o600).catch(async error=>{await reader.cancel();throw error;});
        let size=0;
        try {
          for(;;){
            const {value,done}=await reader.read();if(done)break;
            size+=value.length;if(size>asset.size)throw Error('Public Host download exceeds declared size');
            for(let offset=0;offset<value.length;){downloadCapacity(release,value.length-offset);const result=await output.write(value,offset,value.length-offset);if(!result.bytesWritten)throw Error('Host download write incomplete');offset+=result.bytesWritten;}
          }
          await output.sync();
        } finally { await output.close();await reader.cancel(); }
        await verify(partial,asset);
        await deps.assertOwner();if(stopped.signal.aborted)throw Error('Host update fetch stopped');
        await fs.promises.rename(partial,file);
      } finally { await fs.promises.rm(partial,{force:true}); }
    }
    await deps.assertOwner();if(stopped.signal.aborted)throw Error('Host update fetch stopped');
    try { await fs.promises.writeFile(record,bytes,{flag:'wx',mode:0o600}); }
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST'||await fs.promises.readFile(record,'utf8')!==bytes)throw error;}
    verified={key,file,stamp:stamp(await fs.promises.lstat(file)),receipt};
  }
  const check=async(trigger:'startup'|'interval',scheduledAt:number)=>{
    if(active||stopped.signal.aborted)return;
    active=true;
    const event={package:'host-app' as const,cycleId:randomUUID(),trigger,scheduledAt,startedAt:Date.now(),
      installedVersion:deps.version,installedSourceCommit:deps.sourceCommit,repository:null as string|null};
    let lookupStarted=false,lookupCompleted=false;
    try {
      await deps.assertOwner();report({phase:'checking'});
      event.repository=selectedRepository();event.startedAt=Date.now();
      lookupStarted=true;void writePublicUpdatePollEvent(deps.profile,{...event,outcome:'started'});
      const candidate=await publicHostRelease(deps.platform,selectedRepository());
      const compare=(a:string,b:string)=>{const left=a.split('.').map(Number),right=b.split('.').map(Number);for(let i=0;i<3;i++)if(left[i]!==right[i])return left[i]-right[i];return 0;};
      lookupCompleted=true;void writePublicUpdatePollEvent(deps.profile,{...event,completedAt:Date.now(),
        outcome:compare(candidate.receipt.version,deps.version)>0?'available':'current',receiptVersion:candidate.receipt.version,
        receiptSourceCommit:candidate.receipt.sourceCommit,receiptSha256:createHash('sha256').update(JSON.stringify(candidate.receipt)).digest('hex')});
      // Latest can move backwards when the other platform publishes. Keep the
      // highest verified pending installer and recheck its cached bytes as usual.
      const receipt=verified&&compare(candidate.receipt.version,verified.receipt.version)<0?verified.receipt:candidate.receipt,version=receipt.version;
      await deps.assertOwner();if(stopped.signal.aborted)return;
      if(compare(version,deps.version)<=0){report({phase:'current'});return;}
      const pending=path.join(deps.profile,'host-generation-pending.json');
      if(fs.existsSync(pending)){const ticket=parseHostGenerationTicket(JSON.parse(generationPrivateRead(pending).toString('utf8')));if(ticket.version!==deps.version){report({phase:'pending',version:ticket.version});return;}}
      report({phase:'downloading',version});await cache(receipt);
      await deps.assertOwner();if(stopped.signal.aborted)return;
      if(!deps.apply){report({phase:'ready',version});return;}
      const result=await deps.apply({receipt,file:verified!.file,repository:selectedRepository()});
      report({phase:result==='busy'?'pending':result,version});
    } catch (error) {
      if(!lookupCompleted)void writePublicUpdatePollEvent(deps.profile,{...event,completedAt:Date.now(),outcome:lookupStarted?'unavailable':'owner-unavailable',
        httpStatus:(error as {status?:number}|null)?.status});
      report({phase:'unavailable'});
    }
    finally {active=false;}
  };
  let due=Date.now()+HOST_UPDATE_INTERVAL_MS;
  const timer=setInterval(()=>{const scheduledAt=due;due+=HOST_UPDATE_INTERVAL_MS;void check('interval',scheduledAt);},HOST_UPDATE_INTERVAL_MS);timer.unref();
  void check('startup',Date.now());
  return {dispose(){stopped.abort();clearInterval(timer);}};
}
