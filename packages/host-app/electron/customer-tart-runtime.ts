import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';

const execute = promisify(execFile);
// Official release metadata reviewed with its archive layout. Never accept URLs,
// versions, checksums or destination paths from the renderer.
export const customerTartRelease = Object.freeze({
  version: '2.32.1',
  url: 'https://github.com/openai/tart/releases/download/2.32.1/tart.tar.gz',
  bytes: 22049003,
  sha256: '8554ab4f7fc12afe52f9b7e3093a935673cbac737a83973d2db7a0683c814529',
});

// Fresh vendor guests use the official release with control-socket path and
// descriptor-lifetime fixes. Legacy factory enrollments retain their old pin.
export const customerVendorTartRelease = Object.freeze({
  version: '2.41.1',
  url: 'https://github.com/openai/tart/releases/download/2.41.1/tart.tar.gz',
  bytes: 22959557,
  sha256: 'e680a734febccfce7d4e910c1f7f13fc3b00f19a181c945e2d746de3214c32c2',
});
export type CustomerTartRelease = typeof customerTartRelease | typeof customerVendorTartRelease;

/** Native consent and an authenticated owner/host scope are required by the caller.
 * Extraction happens only after exact release size and digest verification. */
export async function installCustomerTartRuntime(deps: {
  root: string; signal: AbortSignal; release?: CustomerTartRelease; assertLive(): Promise<void>;
  verifyAndSave(appBundle: string): Promise<void>;
  progress(downloadedBytes: number): void;
}): Promise<string> {
  await deps.assertLive();
  const release=deps.release??customerTartRelease;
  if(release!==customerTartRelease&&release!==customerVendorTartRelease)throw new Error('Reviewed VM runtime release required');
  if (!path.isAbsolute(deps.root) || deps.signal.aborted) throw new Error('VM runtime setup cancelled');
  const root = await fs.promises.lstat(deps.root);
  if (!root.isDirectory() || root.isSymbolicLink() || root.uid !== process.getuid?.() ||
      (root.mode & 0o077) || await fs.promises.realpath(deps.root) !== deps.root)
    throw new Error('Private VM runtime directory required');
  const directory = await fs.promises.mkdtemp(path.join(deps.root, 'tart-runtime-'));
  const archive = path.join(directory, 'tart.tar.gz');
  const signal = AbortSignal.any([deps.signal, AbortSignal.timeout(180000)]);
  let installed = false;
  try {
    let url = new URL(release.url);
    let response: Response | undefined;
    for (let redirect = 0; redirect < 5; redirect++) {
      await deps.assertLive();
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
          !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname))
        throw new Error('Unsupported VM runtime download');
      response = await fetch(url, { redirect: 'manual', signal });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('VM runtime download unavailable');
      url = new URL(location, url);
      response = undefined;
    }
    if (!response?.ok || !response.body) throw new Error('VM runtime download unavailable');
    const length = response.headers.get('content-length');
    if (length && length !== String(release.bytes)) {
      await response.body.cancel();
      throw new Error('VM runtime release size changed');
    }
    let bytes = 0; let last = 0;
    const hash = createHash('sha256');
    await pipeline(Readable.fromWeb(response.body as never), new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > release.bytes) { callback(new Error('VM runtime download too large')); return; }
        hash.update(chunk);
        if (bytes - last >= 1024 * 1024) { last = bytes; deps.progress(bytes); }
        callback(null, chunk);
      },
    }), fs.createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal });
    if (bytes !== release.bytes || hash.digest('hex') !== release.sha256)
      throw new Error('VM runtime release verification failed');
    await deps.assertLive();
    // The pinned archive has seven regular files, no links, and a complete app
    // plus its license. Keep both together; never run a downloaded shell script.
    await execute('/usr/bin/tar', ['-xzf', archive, '-C', directory], {
      signal, timeout: 60000, maxBuffer: 4096,
    });
    await fs.promises.unlink(archive);
    const license = await fs.promises.lstat(path.join(directory, 'LICENSE'));
    if (!license.isFile() || license.isSymbolicLink() || license.nlink !== 1 ||
        license.uid !== process.getuid?.() || license.size < 1 || license.size > 16384)
      throw new Error('VM runtime license missing');
    const bundle = path.join(directory, 'tart.app');
    const app = await fs.promises.lstat(bundle);
    if (!app.isDirectory() || app.isSymbolicLink() || app.uid !== process.getuid?.())
      throw new Error('VM runtime application missing');
    await deps.assertLive();
    await deps.verifyAndSave(bundle);
    installed = true;
    return bundle;
  } catch {
    throw new Error('VM runtime installation failed or was cancelled. Retry setup or choose an installed Tart application.');
  } finally {
    if (!installed) await fs.promises.rm(directory, { recursive: true, force: true });
  }
}
