import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import {selectedCustomerGuestRelease,openSelectedCustomerGuestArchive} from './customer-guest-release';
import { isCustomerHostRuntime } from './customer-host-runtime';
import type { CustomerGuestArtifact } from './customer-mac-guest-provisioning';
import {installedCustomerDevelopmentGuestBaseline,openCustomerDevelopmentGuestArchive} from '../../desktop-app/electron/customer-development-guest-baseline';

export { parseCustomerGuestBaseline } from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
import { parseCustomerGuestBaseline, type NativeCustomerGuestBaseline as CustomerGuestBaseline } from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
export type { NativeCustomerGuestBaseline as CustomerGuestBaseline } from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
const archiveStamp = (s: fs.BigIntStats) => [s.dev, s.ino, s.uid, s.gid, s.mode, s.nlink, s.size, s.mtimeNs, s.ctimeNs].join(':');
/** A fixed signed resource only. Absence selects HTTPS; invalid local bytes never do. */
async function bundledArchive(baseline: CustomerGuestBaseline, live: () => Promise<void>, signal: AbortSignal) {
  const resources = process.resourcesPath, file = path.join(resources, 'customer-guest-runtime.zip');
  let before: fs.BigIntStats;
  try { before = fs.lstatSync(file, { bigint: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  const bundle = path.dirname(path.dirname(resources)), uid = process.getuid?.();
  if (process.platform !== 'darwin' || baseline.kind !== 'aglit-customer-native-guest-archive-v2' || !uid || !bundle.endsWith('.app') ||
      path.dirname(process.execPath) !== path.join(bundle, 'Contents/MacOS') || !before.isFile() || before.isSymbolicLink() ||
      ![0n, BigInt(uid)].includes(before.uid) || (before.mode & 0o022n) || before.nlink !== 1n || before.size !== BigInt(baseline.bytes) ||
      fs.realpathSync(file) !== file) throw new Error('Pinned bundled native guest archive required');
  const directories = [bundle, path.join(bundle, 'Contents'), resources].map(directory => {
    const st = fs.lstatSync(directory, { bigint: true });
    if (!st.isDirectory() || st.isSymbolicLink() || ![0n, BigInt(uid)].includes(st.uid) || (st.mode & 0o022n) || fs.realpathSync(directory) !== directory)
      throw new Error('Owned native guest publisher required');
    return { directory, dev: st.dev, ino: st.ino, uid: st.uid, mode: st.mode };
  });
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const assertCurrent = () => {
    if (archiveStamp(fs.fstatSync(fd, { bigint: true })) !== archiveStamp(before) || archiveStamp(fs.lstatSync(file, { bigint: true })) !== archiveStamp(before))
      throw new Error('Bundled native guest archive changed');
    for (const entry of directories) {
      const st = fs.lstatSync(entry.directory, { bigint: true });
      if (!st.isDirectory() || st.isSymbolicLink() || st.dev !== entry.dev || st.ino !== entry.ino || st.uid !== entry.uid || st.mode !== entry.mode ||
          fs.realpathSync(entry.directory) !== entry.directory) throw new Error('Native guest publisher directory changed');
    }
  };
  const verifyPublisher = async () => {
    await live(); assertCurrent();
    const native = async (program: string, args: string[]) => {
      if(signal.aborted)throw new Error('Native guest publisher admission cancelled');
      const child=spawn(program,args,{stdio:['ignore','pipe','pipe'],env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C',LC_ALL:'C'}});
      let closed=false,failed=false,bytes=0,escalation:ReturnType<typeof setTimeout>|undefined;
      const completed=new Promise<number|null>(resolve=>child.once('close',code=>{closed=true;resolve(code);}));
      const stop=()=>{failed=true;if(closed)return;child.kill('SIGTERM');escalation??=setTimeout(()=>{if(!closed)child.kill('SIGKILL');},2000);};
      child.once('error',stop);
      for(const output of [child.stdout,child.stderr]){
        output.on('data',(chunk:Buffer)=>{bytes+=chunk.length;chunk.fill(0);if(bytes>65536)stop();});output.once('error',stop);
      }
      const timeout=setTimeout(stop,30000);signal.addEventListener('abort',stop,{once:true});if(signal.aborted)stop();
      let bound:ReturnType<typeof setTimeout>|undefined,cleanupBound:ReturnType<typeof setTimeout>|undefined;
      try{
        const code=await Promise.race([completed,new Promise<never>((_resolve,reject)=>{bound=setTimeout(()=>{stop();reject(new Error('Native guest publisher command did not settle'));},35000);})]);
        if(failed||code!==0||signal.aborted)throw new Error('Installed native guest publisher admission failed');
      }finally{
        clearTimeout(timeout);clearTimeout(bound);signal.removeEventListener('abort',stop);
        try{
          if(!closed){stop();await Promise.race([completed,new Promise<never>((_resolve,reject)=>{cleanupBound=setTimeout(()=>reject(new Error('Owned native publisher command needs cleanup')),5000);})]);}
        }finally{clearTimeout(escalation);clearTimeout(cleanupBound);child.stdout.destroy();child.stderr.destroy();}
      }
    };
    await native('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', '-R',
      '=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"', bundle]);
    await native('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle]);
    await live(); assertCurrent();
  };
  try { assertCurrent(); await verifyPublisher(); return { fd, assertCurrent, verifyPublisher, close: () => fs.closeSync(fd) }; }
  catch (error) { fs.closeSync(fd); throw error; }
}
export function installedCustomerGuestBaseline(): CustomerGuestBaseline {
  if (!isCustomerHostRuntime()) throw new Error('Installed customer controller required');
  const development=installedCustomerDevelopmentGuestBaseline();
  if(development)return development;
  const selected=selectedCustomerGuestRelease('darwin');
  if(selected)return parseCustomerGuestBaseline(selected.release.baseline);
  const file = path.join(process.resourcesPath, 'customer-guest-baseline.json');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size < 1 || st.size > 16384 || fs.realpathSync(file) !== file) throw new Error('Installed baseline binding unavailable');
    const baseline = parseCustomerGuestBaseline(JSON.parse(fs.readFileSync(fd, 'utf8')));
    const after = fs.fstatSync(fd), current = fs.lstatSync(file);
    if (st.dev !== current.dev || st.ino !== current.ino || st.size !== after.size || st.mtimeMs !== after.mtimeMs || st.ctimeMs !== after.ctimeMs)
      throw new Error('Installed baseline binding changed');
    return baseline;
  } finally { fs.closeSync(fd); }
}

/** Recover an interrupted admission only from exact source-admitted archive
 * bytes. The archive contains no VM identity; normal installation still checks
 * the publisher and binds the app to the current original guest. Unknown files
 * and ambiguous directories remain untouched. */
export async function recoverCustomerGuestBaseline(directory:string, baselines:readonly CustomerGuestBaseline[],
  assertLive:()=>Promise<unknown>, signal:AbortSignal):Promise<CustomerGuestArtifact|null> {
  const denied=()=>Error('Original guest artifact admission is incomplete; existing files are preserved');
  const original=fs.lstatSync(directory,{bigint:true});
  const entries=await fs.promises.readdir(directory);
  if(!entries.length)return null;
  if(entries.length!==1||!/^guest-baseline-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.zip$/.test(entries[0]))throw denied();
  const file=path.join(directory,entries[0]),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const before=fs.fstatSync(fd,{bigint:true}),uid=BigInt(process.getuid!());
    const current=async()=>{
      await assertLive();
      const root=fs.lstatSync(directory,{bigint:true});
      if(signal.aborted||!root.isDirectory()||root.isSymbolicLink()||root.uid!==uid||(root.mode&0o077n)||
        root.dev!==original.dev||root.ino!==original.ino||fs.realpathSync(directory)!==directory||
        archiveStamp(fs.fstatSync(fd,{bigint:true}))!==archiveStamp(before)||
        archiveStamp(fs.lstatSync(file,{bigint:true}))!==archiveStamp(before))throw denied();
    };
    if(!before.isFile()||before.uid!==uid||before.nlink!==1n||(before.mode&0o777n)!==0o600n)throw denied();
    const candidates=baselines.filter(value=>BigInt(value.bytes)===before.size);
    if(!candidates.length)throw denied();
    await current();const hash=createHash('sha256');
    for await(const chunk of fs.createReadStream(file,{fd,autoClose:false,start:0,end:Number(before.size)-1})){
      await current();hash.update(chunk);
    }
    await current();const digest=hash.digest('hex'),baseline=candidates.find(value=>value.sha256===digest);
    if(!baseline||JSON.stringify(await fs.promises.readdir(directory))!==JSON.stringify(entries))throw denied();
    return Object.freeze({file,sha256:baseline.sha256,nativeBaseline:baseline});
  }finally{fs.closeSync(fd)}
}

/** Exact pinned public archive only. Never copies or launches the thin host App. */
export async function acquireCustomerGuestBaseline(directory: string, assertLive: () => Promise<unknown>, signal: AbortSignal): Promise<CustomerGuestArtifact> {
  const baseline = installedCustomerGuestBaseline();
  const selected=baseline.kind==='aglit-local-development-guest-baseline-v1'?undefined:selectedCustomerGuestRelease('darwin');
  const original = fs.lstatSync(directory);
  const live = async () => {
    await assertLive();
    const st = fs.lstatSync(directory);
    if (signal.aborted || !st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid?.() || (st.mode & 0o077) ||
        st.dev !== original.dev || st.ino !== original.ino || fs.realpathSync(directory) !== directory ||
        JSON.stringify(installedCustomerGuestBaseline()) !== JSON.stringify(baseline)) throw new Error('Native baseline acquisition revoked');
  };
  await live();
  const file = path.join(directory, 'guest-baseline-' + randomUUID() + '.zip');
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  const owned = fs.fstatSync(fd); let complete = false;
  try {
    const bundled = baseline.kind==='aglit-local-development-guest-baseline-v1'?openCustomerDevelopmentGuestArchive(baseline):selected ? null : await bundledArchive(baseline, live, signal);
    if(selected || bundled){
      if(selected && JSON.stringify(selected.release.baseline)!==JSON.stringify(baseline))throw Error('Selected guest release changed');
      const source=selected ? openSelectedCustomerGuestArchive(selected.stagedArchive,baseline.bytes) : bundled!;
      try{const hash=createHash('sha256'),buffer=Buffer.alloc(1024*1024);let size=0;
        for(;;){await live();source.assertCurrent();const count=fs.readSync(source.fd,buffer,0,buffer.length,null);if(!count)break;size+=count;if(size>baseline.bytes)throw Error('Guest archive budget exceeded');hash.update(buffer.subarray(0,count));let offset=0;while(offset<count)offset+=fs.writeSync(fd,buffer,offset,count-offset);}
        await live();source.assertCurrent();fs.fsyncSync(fd);const final=fs.fstatSync(fd),named=fs.lstatSync(file);
        if(size!==baseline.bytes||hash.digest('hex')!==baseline.sha256||final.dev!==owned.dev||final.ino!==owned.ino||named.dev!==owned.dev||named.ino!==owned.ino||final.size!==baseline.bytes||final.nlink!==1||(final.mode&0o777)!==0o600)throw Error('Exact signed guest archive required');
        if(bundled){
          const before=archiveStamp(fs.fstatSync(fd,{bigint:true})),copied=createHash('sha256');let offset=0;
          for(;;){await live();source.assertCurrent();const count=fs.readSync(fd,buffer,0,buffer.length,offset);if(!count)break;offset+=count;if(offset>baseline.bytes)throw Error('Bundled guest copy exceeds baseline');copied.update(buffer.subarray(0,count));}
          if(offset!==baseline.bytes||copied.digest('hex')!==baseline.sha256||archiveStamp(fs.fstatSync(fd,{bigint:true}))!==before||archiveStamp(fs.lstatSync(file,{bigint:true}))!==before)throw Error('Bundled guest copy changed');
          await bundled.verifyPublisher();
        }
        complete=true;return Object.freeze({file,sha256:baseline.sha256,nativeBaseline:baseline});
      }finally{source.close();}
    }
    if(baseline.kind==='aglit-local-development-guest-baseline-v1')throw Error('Local development guest archive is required; downloading a substitute is forbidden');
    let url = baseline.url, response: Response | undefined;
    const timed = AbortSignal.any([signal, AbortSignal.timeout(20 * 60 * 1000)]);
    for (let redirects = 0; redirects <= 4; redirects++) {
      await live();
      response = await fetch(url, { redirect: 'manual', credentials: 'omit', signal: timed, headers: { 'accept-encoding': 'identity' } });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location'); await response.body?.cancel();
      if (!location || redirects === 4) throw new Error('Immutable baseline download unavailable');
      const next = new URL(location, url);
      if (next.protocol !== 'https:' || next.username || next.password || next.port || next.hash ||
          !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(next.hostname)) throw new Error('Public GitHub baseline transport required');
      url = next.href;
    }
    if (!response?.ok || !response.body || response.headers.get('content-encoding') && response.headers.get('content-encoding') !== 'identity' ||
        response.headers.get('content-length') && Number(response.headers.get('content-length')) !== baseline.bytes) throw new Error('Reviewed baseline download mismatch');
    const hash = createHash('sha256'), reader = response.body.getReader(); let size = 0;
    try { while (true) { const next = await reader.read(); if (next.done) break; await live(); size += next.value.length;
      if (size > baseline.bytes) throw new Error('Baseline download budget exceeded');
      hash.update(next.value); let offset = 0; while (offset < next.value.length) offset += fs.writeSync(fd, next.value, offset);
    } } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    await live(); fs.fsyncSync(fd);
    const st = fs.fstatSync(fd), named = fs.lstatSync(file);
    if (size !== baseline.bytes || hash.digest('hex') !== baseline.sha256 || st.dev !== owned.dev || st.ino !== owned.ino ||
        st.dev !== named.dev || st.ino !== named.ino || st.size !== baseline.bytes || st.nlink !== 1 || (st.mode & 0o777) !== 0o600)
      throw new Error('Actual native baseline bytes changed');
    complete = true; return Object.freeze({ file, sha256: baseline.sha256, nativeBaseline: baseline });
  } finally {
    fs.closeSync(fd);
    if (!complete) { const st = fs.lstatSync(file); if (st.dev !== owned.dev || st.ino !== owned.ino) throw new Error('Original baseline partial preserved'); fs.unlinkSync(file); }
  }
}
