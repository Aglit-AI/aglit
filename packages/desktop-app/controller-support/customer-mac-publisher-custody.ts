/** Native publisher admission custody. Never follows a bundle link outside its signed tree. */
import type fs from 'node:fs';
import path from 'node:path';

const stamp = (s: fs.BigIntStats) => [s.dev, s.ino, s.uid, s.gid, s.mode, s.nlink, s.size, s.mtimeNs, s.ctimeNs];
type Entry = { file: string; stamp: bigint[]; link?: string };

export async function sealCustomerMacPublisherBundle(physicalFs: typeof fs, bundle: string, rejected: () => Error) {
  const uid = process.getuid?.();
  if (!uid || !path.isAbsolute(bundle) || await physicalFs.promises.realpath(bundle) !== bundle) throw rejected();
  const entries: Entry[] = []; let bytes = 0n;
  const inside = (file: string) => file === bundle || file.startsWith(bundle + path.sep);
  const capture = async (file: string): Promise<void> => {
    if (entries.length >= 8192 || !inside(file)) throw rejected();
    const stat = await physicalFs.promises.lstat(file, { bigint: true });
    // Customer installs can be owned by the logged-in user or the OS installer.
    // Every observed owner remains pinned; a different local user's tree rejects.
    if (stat.uid !== BigInt(uid) && stat.uid !== 0n) throw rejected();
    const entry: Entry = { file, stamp: stamp(stat) }; entries.push(entry);
    if (stat.isSymbolicLink()) {
      entry.link = await physicalFs.promises.readlink(file);
      if (Buffer.byteLength(entry.link) > 4096 || !inside(await physicalFs.promises.realpath(file))) throw rejected();
    } else {
      if ((stat.mode & 0o022n) !== 0n) throw rejected();
      if (stat.isDirectory()) {
        const leaves = await physicalFs.promises.readdir(file);
        if (leaves.length + entries.length > 8192) throw rejected();
        for (const leaf of leaves.sort()) await capture(path.join(file, leaf));
      } else if (stat.isFile()) {
        bytes += stat.size;
        if (stat.nlink !== 1n || bytes > 2n * 1024n ** 3n) throw rejected();
      } else throw rejected();
    }
  };
  await capture(bundle);
  let checking: Promise<void> | undefined;
  const stable = async () => {
    const original = checking ??= (async () => {
      // Bounded metadata batches keep the native guardian's event loop available.
      for (let offset = 0; offset < entries.length; offset += 32) {
        await Promise.all(entries.slice(offset, offset + 32).map(async entry => {
          const current = stamp(await physicalFs.promises.lstat(entry.file, { bigint: true }));
          if (current.some((value, index) => value !== entry.stamp[index]) ||
              (entry.link !== undefined && (await physicalFs.promises.readlink(entry.file) !== entry.link ||
               !inside(await physicalFs.promises.realpath(entry.file))))) throw rejected();
        }));
      }
    })();
    try { await original; } finally { if (checking === original) checking = undefined; }
  };
  await stable();
  return Object.freeze({ stable, entries: entries.length, bytes });
}
