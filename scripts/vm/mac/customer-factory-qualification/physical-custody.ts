/** Tooling-only physical artifact custody. No Electron main entry side effects. */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import type fs from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import os from 'node:os';
const physicalFs = require('original-fs') as typeof import('node:fs');
const uid = process.getuid?.();
const sameFile = (a: fs.Stats, b: fs.Stats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode &&
  a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
/** Retained native input, archive and code custody. Never opens a caller-selected path. */
export class PhysicalCustody {
  constructor(private readonly reject: () => Error) {}
  private directories = new Map<string, { fd: FileHandle; stamp: fs.Stats }>();
  private files = new Map<string, { fd: FileHandle; stamp: fs.Stats; configuration?: { sha256: string; stamp: fs.BigIntStats } }>();
  async directory(file: string, privateDirectory = false) {
    const st = await physicalFs.promises.lstat(file);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid || (st.mode & (privateDirectory ? 0o077 : 0o022)) ||
        await physicalFs.promises.realpath(file) !== file) throw this.reject();
    let held = this.directories.get(file);
    if (!held) {
      const fd = await physicalFs.promises.open(file, physicalFs.constants.O_RDONLY | physicalFs.constants.O_DIRECTORY | physicalFs.constants.O_NOFOLLOW);
      held = { fd, stamp: await fd.stat() }; this.directories.set(file, held);
    }
    const now = await held.fd.stat();
    if (now.dev !== st.dev || now.ino !== st.ino || st.dev !== held.stamp.dev || st.ino !== held.stamp.ino ||
        now.uid !== uid || now.mode !== st.mode) throw this.reject();
  }
  async file(file: string, limit: number, privateFile = false) {
    const named = await physicalFs.promises.lstat(file);
    if (!named.isFile() || named.isSymbolicLink() || named.uid !== uid || named.nlink !== 1 ||
        named.size < 1 || named.size > limit || (named.mode & (privateFile ? 0o077 : 0o022)) ||
        await physicalFs.promises.realpath(file) !== file) throw this.reject();
    let held = this.files.get(file);
    if (!held) {
      const fd = await physicalFs.promises.open(file, physicalFs.constants.O_RDONLY | physicalFs.constants.O_NOFOLLOW);
      held = { fd, stamp: await fd.stat() }; this.files.set(file, held);
    }
    if (held.configuration) await this.configurationStable(file, held);
    else if (!sameFile(held.stamp, named) || !sameFile(held.stamp, await held.fd.stat())) throw this.reject();
    return held;
  }
  /** Only the already held, hash-bound Tart config may cross native metadata access. */
  async pinConfigurationContent(file: string, sha256: string) {
    if (!file.endsWith('/config.json') || !/^[a-f0-9]{64}$/.test(sha256)) throw this.reject();
    const held = await this.file(file, 32768, true);
    const stamp = await held.fd.stat({ bigint: true });
    if (held.configuration || await this.hash(file, 32768, true) !== sha256) throw this.reject();
    const exact = (value: fs.BigIntStats) => (['dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtimeNs', 'ctimeNs'] as const)
      .every(key => value[key] === stamp[key]);
    if (!exact(await held.fd.stat({ bigint: true })) || !exact(await physicalFs.promises.lstat(file, { bigint: true }))) throw this.reject();
    held.configuration = { sha256, stamp }; await this.configurationStable(file, held);
  }
  private async configurationStable(file: string, held: { fd: FileHandle; configuration?: { sha256: string; stamp: fs.BigIntStats } }) {
    const pin = held.configuration; if (!pin) throw this.reject();
    const before = await held.fd.stat({ bigint: true });
    const named = await physicalFs.promises.lstat(file, { bigint: true });
    const keys = ['dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtimeNs', 'ctimeNs'] as const;
    const same = (a: fs.BigIntStats, b: fs.BigIntStats) => keys.every(key => a[key] === b[key]);
    if (!before.isFile() || !named.isFile() || keys.some(key => key !== 'ctimeNs' && before[key] !== pin.stamp[key]) || !same(before, named)) throw this.reject();
    const bytes = Buffer.alloc(Number(before.size));
    try {
      for (let at = 0; at < bytes.length;) {
        const { bytesRead } = await held.fd.read(bytes, at, bytes.length - at, at);
        if (!bytesRead) throw this.reject(); at += bytesRead;
      }
      if (createHash('sha256').update(bytes).digest('hex') !== pin.sha256 || !same(before, await held.fd.stat({ bigint: true })) ||
          !same(before, await physicalFs.promises.lstat(file, { bigint: true }))) throw this.reject();
    } finally { bytes.fill(0); }
  }
  async hash(file: string, limit: number, privateFile = false) {
    const held = await this.file(file, limit, privateFile); const hash = createHash('sha256'); const chunk = Buffer.alloc(1048576);
    try {
      for (let at = 0; at < held.stamp.size;) {
        const { bytesRead } = await held.fd.read(chunk, 0, Math.min(chunk.length, held.stamp.size - at), at);
        if (!bytesRead) throw this.reject(); hash.update(chunk.subarray(0, bytesRead)); at += bytesRead;
      }
      await this.file(file, limit, privateFile); return hash.digest('hex');
    } finally { chunk.fill(0); }
  }
  async small(file: string, limit: number) {
    const held = await this.file(file, limit); const bytes = Buffer.alloc(held.stamp.size);
    try {
      let at = 0; while (at < bytes.length) {
        const { bytesRead } = await held.fd.read(bytes, at, bytes.length - at, at); if (!bytesRead) throw this.reject(); at += bytesRead;
      }
      await this.file(file, limit); return bytes.toString('utf8');
    } finally { bytes.fill(0); }
  }
  async stable() {
    for (const [file, held] of this.directories) {
      const named = await physicalFs.promises.lstat(file); const current = await held.fd.stat();
      if (named.dev !== held.stamp.dev || named.ino !== held.stamp.ino || current.dev !== named.dev || current.ino !== named.ino ||
          named.uid !== uid || named.mode !== held.stamp.mode || named.isSymbolicLink()) throw this.reject();
    }
    for (const [file, held] of this.files) {
      if (held.configuration) await this.configurationStable(file, held);
      else if (!sameFile(held.stamp, await held.fd.stat()) ||
          !sameFile(held.stamp, await physicalFs.promises.lstat(file))) throw this.reject();
    }
  }
  async sync(file: string) { const held = this.directories.get(file); if (!held) throw this.reject(); await this.stable(); await held.fd.sync(); await this.stable(); }
  async close() { for (const h of [...this.files.values(), ...this.directories.values()]) await h.fd.close(); this.files.clear(); this.directories.clear(); }
}

/** Bounded native checks and the exact held-descriptor archive clone. No private stdin. */
export async function publicNative(executable: string, args: string[], signal: AbortSignal,
  rejected: (kind?: 'cancelled' | 'native-failure' | 'native-timeout') => Error, options: { timeoutMs?: number; stdoutOnly?: boolean;
    archiveFiles?: readonly [number, number]; onOwnedChild?(child: ChildProcess): void; onExit?(code: number | null): void } = {}): Promise<string> {
  if (signal.aborted) throw rejected(signal.aborted ? 'cancelled' : 'native-failure');
  const files = options.archiveFiles;
  if (files && (!Array.isArray(files) || files.length !== 2 || files.some(fd => !Number.isSafeInteger(fd) || fd < 3 || fd > 0x7fffffff) ||
      !executable.endsWith('/customer-tart-channel') || args.length !== 1 || args[0] !== '--clone-local-archive')) throw rejected('native-failure');
  const child = spawn(executable, args, { cwd: '/', stdio: ['ignore', 'pipe', 'pipe', ...(files ?? [])],
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: os.homedir(), USER: os.userInfo().username,
      LOGNAME: os.userInfo().username, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } });
  const output: Buffer[] = []; let bytes = 0; let failed = false; let closed = false; let timedOut = false;
  const failure = () => rejected(signal.aborted ? 'cancelled' : timedOut ? 'native-timeout' : 'native-failure');
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const abort = () => { failed = true; if (!closed) child.kill('SIGTERM'); escalation ??= setTimeout(() => { if (!closed) child.kill('SIGKILL'); }, 1000); };
  const completed = new Promise<number | null>(resolve => { child.once('close', code => { closed = true; resolve(code); }); });
  child.once('error', abort); for (const stream of [child.stdout, child.stderr]) stream!.on('data', (chunk: Buffer) => {
    if (options.stdoutOnly && stream === child.stderr) { chunk.fill(0); return; }
    bytes += chunk.length; if (bytes > 65536 || failed) { chunk.fill(0); abort(); } else output.push(chunk);
  });
  const limit = Math.min(30000, options.timeoutMs ?? 30000);
  const timer = setTimeout(() => { timedOut = true; abort(); }, limit); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
  let bound: ReturnType<typeof setTimeout> | undefined;
  try {
    options.onOwnedChild?.(child);
    const code = await Promise.race([completed, new Promise<never>((_resolve, reject) => { bound = setTimeout(() => { timedOut = true; abort(); reject(failure()); }, limit + 5000); })]);
    options.onExit?.(code);
    if (failed || code !== 0 || signal.aborted) throw failure();
    const result = Buffer.concat(output); try { return result.toString('utf8').trim(); } finally { result.fill(0); }
  } finally {
    clearTimeout(timer); clearTimeout(bound); signal.removeEventListener('abort', abort);
    if (!closed) { abort(); await Promise.race([completed, new Promise(resolve => setTimeout(resolve, 1500))]); }
    clearTimeout(escalation); child.stdout!.destroy(); child.stderr!.destroy(); for (const chunk of output) chunk.fill(0);
    if (!closed) throw failure();
  }
}
