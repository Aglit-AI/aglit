import { createHash, randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';

export const MAX_EMPLOYEE_TRANSFER_BYTES = 1024 * 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;

/** The caller supplies authenticated employee/task routing; no bytes enter model/tool JSON. */
export async function withVerifiedFileStream<T>(
  sourcePath: string,
  signal: AbortSignal,
  send: (file: { stream: Readable; byteCount: number; sha256: string }) => Promise<T>
): Promise<T> {
  if (!path.isAbsolute(sourcePath)) throw new Error('source_path must be absolute');
  signal.throwIfAborted();
  const source = await fs.open(sourcePath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  let stream: Readable | undefined;
  try {
    const stat = await source.stat();
    if (!stat.isFile() || stat.size > MAX_EMPLOYEE_TRANSFER_BYTES) {
      throw new Error('Transfer source must be a regular file of at most 1 GiB');
    }
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    let position = 0;
    while (position < stat.size) {
      signal.throwIfAborted();
      const { bytesRead } = await source.read(buffer, 0, Math.min(buffer.length, stat.size - position), position);
      if (!bytesRead) throw new Error('Transfer source changed while hashing');
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    signal.throwIfAborted();
    stream = source.createReadStream({ autoClose: false, start: 0, highWaterMark: CHUNK_BYTES });
    // Receiver independently verifies both claims; changed source bytes never publish.
    return await send({ stream, byteCount: stat.size, sha256: hash.digest('hex') });
  } finally {
    stream?.destroy();
    await source.close();
  }
}

/** Stream to a fresh scoped directory, verify, then publish with atomic no-clobber. */
export async function publishVerifiedSessionAsset(options: {
  userDataPath: string;
  sessionRoot: string;
  requestId: string;
  assetName: string;
  byteCount: number;
  sha256: string;
  stream: AsyncIterable<Buffer | Uint8Array>;
  signal?: AbortSignal;
}): Promise<{ filePath: string; byteCount: number; sha256: string }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}(?![\s\S])/.test(options.requestId) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}(?![\s\S])/.test(options.assetName) ||
      !Number.isSafeInteger(options.byteCount) || options.byteCount < 0 || options.byteCount > MAX_EMPLOYEE_TRANSFER_BYTES ||
      !/^[a-f0-9]{64}(?![\s\S])/.test(options.sha256)) throw new Error('Invalid transfer metadata');
  options.signal?.throwIfAborted();
  const relative = path.relative(options.userDataPath, options.sessionRoot);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Invalid session root');
  let checked = await fs.realpath(options.userDataPath);
  for (const segment of relative.split(path.sep)) {
    checked = path.join(checked, segment);
    const stat = await fs.lstat(checked);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Session ancestor must be a real directory');
  }
  const transfersRoot = path.join(checked, 'transfers');
  await fs.mkdir(transfersRoot, { mode: 0o700 }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  const rootStat = await fs.lstat(transfersRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Invalid transfers directory');
  const directory = path.join(transfersRoot, options.requestId);
  await fs.mkdir(directory, { mode: 0o700 });
  const temporary = path.join(directory, `.${randomUUID()}.partial`);
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  let published = false;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    const hash = createHash('sha256');
    let byteCount = 0;
    for await (const bytes of options.stream) {
      options.signal?.throwIfAborted();
      byteCount += bytes.length;
      if (byteCount > options.byteCount) throw new Error('Transfer exceeds signed byte count');
      hash.update(bytes);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset);
        if (!bytesWritten) throw new Error('Transfer write made no progress');
        offset += bytesWritten;
      }
    }
    options.signal?.throwIfAborted();
    const sha256 = hash.digest('hex');
    if (byteCount !== options.byteCount || sha256 !== options.sha256) throw new Error('Transfer byte count or SHA-256 mismatch');
    await handle.sync();
    await handle.close();
    handle = undefined;
    const filePath = path.join(directory, options.assetName);
    await fs.link(temporary, filePath);
    published = true;
    if (process.platform !== 'win32') {
      const dir = await fs.open(directory, 'r');
      try { await dir.sync(); } finally { await dir.close(); }
    }
    return { filePath, byteCount, sha256 };
  } finally {
    await handle?.close().catch(() => undefined);
    await fs.unlink(temporary).catch(() => undefined);
    if (!published) await fs.rmdir(directory).catch(() => undefined);
  }
}
