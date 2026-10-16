import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {selectedCustomerGuestRelease,openSelectedCustomerGuestArchive} from './customer-guest-release';
import { isCustomerHostRuntime } from './customer-host-runtime';
import type { CustomerGuestArtifact } from './customer-mac-guest-provisioning';

export { parseCustomerGuestBaseline } from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
import { parseCustomerGuestBaseline, type CustomerGuestBaseline } from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
export type { CustomerGuestBaseline } from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
export function installedCustomerGuestBaseline(): CustomerGuestBaseline {
  if (!isCustomerHostRuntime()) throw new Error('Installed customer controller required');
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

/** Exact pinned public archive only. Never copies or launches the thin host App. */
export async function acquireCustomerGuestBaseline(directory: string, assertLive: () => Promise<unknown>, signal: AbortSignal): Promise<CustomerGuestArtifact> {
  const baseline = installedCustomerGuestBaseline();
  const selected=selectedCustomerGuestRelease('darwin');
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
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  const owned = fs.fstatSync(fd); let complete = false;
  try {
    if(selected){
      if(JSON.stringify(selected.release.baseline)!==JSON.stringify(baseline))throw Error('Selected guest release changed');
      const source=openSelectedCustomerGuestArchive(selected.stagedArchive,baseline.bytes);
      try{const hash=createHash('sha256'),buffer=Buffer.alloc(1024*1024);let size=0;
        for(;;){await live();source.assertCurrent();const count=fs.readSync(source.fd,buffer,0,buffer.length,null);if(!count)break;size+=count;if(size>baseline.bytes)throw Error('Guest archive budget exceeded');hash.update(buffer.subarray(0,count));let offset=0;while(offset<count)offset+=fs.writeSync(fd,buffer,offset,count-offset);}
        await live();source.assertCurrent();fs.fsyncSync(fd);const final=fs.fstatSync(fd),named=fs.lstatSync(file);
        if(size!==baseline.bytes||hash.digest('hex')!==baseline.sha256||final.dev!==owned.dev||final.ino!==owned.ino||named.dev!==owned.dev||named.ino!==owned.ino||final.nlink!==1||(final.mode&0o777)!==0o600)throw Error('Exact signed guest archive required');
        complete=true;return Object.freeze({file,sha256:baseline.sha256,nativeBaseline:baseline});
      }finally{source.close();}
    }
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
