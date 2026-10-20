import { dialog, type BrowserWindow, type OpenDialogOptions } from 'electron';
import fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const rejected = () => new Error('Choose the downloaded setup image for this app release. Its original file must remain unchanged.');
const stamp = (value: fs.BigIntStats) => [value.dev, value.ino, value.mode, value.uid, value.gid,
  value.nlink, value.size, value.mtimeNs, value.ctimeNs].join(':');
const directoryStamp = (value: fs.BigIntStats) => [value.dev, value.ino, value.mode, value.uid, value.gid].join(':');

/** Native file-picker custody. A path never travels through the renderer or grants release authority. */
export class CustomerMacFactoryLocalArchive {
  private closed?: Promise<void>;
  private constructor(private readonly file: string, private readonly input: FileHandle,
    private readonly parent: FileHandle, private readonly fileStamp: string,
    private readonly parentStamp: string, private readonly bytes: number, private readonly sha256: string) {}

  static async choose(parentWindow: BrowserWindow | undefined, expected: { bytes: number; sha256: string },
    ownerUid: number, signal: AbortSignal, live: () => Promise<void>): Promise<CustomerMacFactoryLocalArchive | undefined> {
    let input: FileHandle | undefined, parent: FileHandle | undefined;
    try {
      if (process.platform !== 'darwin' || ownerUid !== process.getuid?.() || !Number.isSafeInteger(expected.bytes) ||
          expected.bytes < 1 || expected.bytes > 64 * 1024 ** 3 || !/^[a-f0-9]{64}$/.test(expected.sha256)) throw rejected();
      await live(); signal.throwIfAborted();
      const options: OpenDialogOptions = { title: 'Choose downloaded setup image', buttonLabel: 'Use setup image',
        properties: ['openFile'], filters: [{ name: 'Aglit setup image', extensions: ['tvm'] }] };
      const selected = parentWindow ? await dialog.showOpenDialog(parentWindow, options) : await dialog.showOpenDialog(options);
      await live(); signal.throwIfAborted();
      if (selected.canceled) return;
      if (selected.filePaths.length !== 1) throw rejected();
      const file = selected.filePaths[0];
      if (!path.isAbsolute(file) || /[\0\r\n]/.test(file) || path.extname(file).toLowerCase() !== '.tvm' ||
          await fs.promises.realpath(file) !== file) throw rejected();
      const named = await fs.promises.lstat(file, { bigint: true });
      const directory = await fs.promises.lstat(path.dirname(file), { bigint: true });
      if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1n || named.uid !== BigInt(ownerUid) ||
          (named.mode & 0o022n) !== 0n || named.size !== BigInt(expected.bytes) ||
          !directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== BigInt(ownerUid) ||
          (directory.mode & 0o022n) !== 0n) throw rejected();
      parent = await fs.promises.open(path.dirname(file), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
      input = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const archive = new CustomerMacFactoryLocalArchive(file, input, parent, stamp(named), directoryStamp(directory), expected.bytes, expected.sha256);
      await archive.stable();
      const digest = createHash('sha256'), buffer = Buffer.alloc(1024 ** 2);
      let position = 0;
      while (position < expected.bytes) {
        signal.throwIfAborted();
        const read = await input.read(buffer, 0, Math.min(buffer.length, expected.bytes - position), position);
        if (!read.bytesRead) throw rejected();
        digest.update(buffer.subarray(0, read.bytesRead)); position += read.bytesRead;
        if (position % (64 * 1024 ** 2) === 0) await archive.stable();
      }
      if (digest.digest('hex') !== expected.sha256) throw rejected();
      await archive.stable(); await live(); signal.throwIfAborted();
      return archive;
    } catch {
      await Promise.allSettled([input?.close(), parent?.close()]);
      if (signal.aborted) throw new Error('Choosing the setup image was cancelled');
      throw rejected();
    }
  }

  private async stable(): Promise<void> {
    if (this.closed) throw rejected();
    const [opened, named, heldParent, namedParent] = await Promise.all([this.input.stat({ bigint: true }),
      fs.promises.lstat(this.file, { bigint: true }), this.parent.stat({ bigint: true }),
      fs.promises.lstat(path.dirname(this.file), { bigint: true })]);
    if (stamp(opened) !== this.fileStamp || stamp(named) !== this.fileStamp ||
        directoryStamp(heldParent) !== this.parentStamp || directoryStamp(namedParent) !== this.parentStamp ||
        await fs.promises.realpath(this.file) !== this.file) throw rejected();
  }

  async copyTo(destination: string, signal: AbortSignal, live: () => Promise<void>, progress: (bytes: number) => void): Promise<void> {
    try {
      await live(); await this.stable(); signal.throwIfAborted();
      let bytes = 0, reported = 0;
      const digest = createHash('sha256');
      await pipeline(this.input.createReadStream({ autoClose: false, start: 0 }),
        new Transform({ transform: (chunk: Buffer, _encoding, callback) => {
          try {
            bytes += chunk.length;
            if (bytes > this.bytes) throw rejected();
            digest.update(chunk);
            if (bytes - reported >= 4 * 1024 ** 2) { reported = bytes; progress(bytes); }
          } catch { callback(rejected()); return; }
          callback(null, chunk);
        } }), fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal });
      if (bytes !== this.bytes || digest.digest('hex') !== this.sha256) throw rejected();
      await this.stable(); await live(); signal.throwIfAborted();
    } catch (error) {
      if (error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOSPC')
        throw Object.assign(new Error('Not enough space to copy the downloaded setup image'), { code: 'ENOSPC' });
      if (signal.aborted) throw new Error('Copying the setup image was cancelled');
      throw rejected();
    }
  }

  close(): Promise<void> {
    return this.closed ??= Promise.all([this.input.close(), this.parent.close()]).then(() => undefined);
  }
}
