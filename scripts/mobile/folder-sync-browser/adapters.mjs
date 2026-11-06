import { Buffer } from 'buffer/';
import { sha256 } from '@noble/hashes/sha256';
import { deflateSync, Inflate } from 'fflate';
export { Buffer };
export const crypto = {
  randomUUID: () => globalThis.crypto.randomUUID(),
  createHash(algorithm) {
    if (algorithm !== 'sha256') throw Error('Unsupported sync digest');
    let input;
    return { update(bytes) { input = typeof bytes === 'string' ? Buffer.from(bytes) : bytes; return this; }, digest(format) { const hash = Buffer.from(sha256(input)); return format ? hash.toString(format) : hash; } };
  },
};
const normalize = value => {
  const parts = [];
  for (const part of value.split('/')) { if (!part || part === '.') continue; if (part === '..') parts.pop(); else parts.push(part); }
  return '/' + parts.join('/');
};
export const path = {
  sep: '/', resolve: (...parts) => normalize(parts.join('/')), join: (...parts) => normalize(parts.join('/')),
  dirname: value => value.slice(0, value.lastIndexOf('/')) || '/', isAbsolute: value => value.startsWith('/'),
  parse: () => ({ root: '/' }), relative: (from, to) => {
    const a = normalize(from).split('/').filter(Boolean), b = normalize(to).split('/').filter(Boolean);
    let common = 0; while (a[common] && a[common] === b[common]) common++;
    return [...a.slice(common).map(() => '..'), ...b.slice(common)].join('/');
  },
};
export const os = { homedir: () => '/home/mobile' };
export const zlib = { deflateRawSync: input => Buffer.from(deflateSync(input)), inflateRawSync: (input, { maxOutputLength }) => {
  const chunks = []; let size = 0;
  const stream = new Inflate(bytes => {
    size += bytes.length;
    if (size > maxOutputLength) throw Error('Inflated sync block exceeds its allowance');
    chunks.push(Buffer.from(bytes));
  });
  // Small compressed input slices bound intermediate allocation even for an
  // authenticated peer sending a highly expanding invalid block.
  for (let offset = 0; offset < input.length; offset += 64) stream.push(input.subarray(offset, offset + 64), offset + 64 >= input.length);
  return Buffer.concat(chunks);
} };
const CHUNK = 24 * 1024;
/** Every adapter instance captures one native capability, never a mutable account. */
export function filesystem(call) {
  async function io(method, input = {}) {
    const result = await call({ method, ...input });
    if (result.error) { const error = Error(result.error.message); error.code = result.error.code; throw error; }
    return result;
  }
  const stat = async file => {
    const value = await io('stat', { path: file });
    return { size: value.size, mtimeMs: value.modified, ctimeMs: value.modified, ino: file.normalize('NFC').toLowerCase(), dev: 1, mode: 0o600,
      isDirectory: () => value.directory, isFile: () => !value.directory, isSymbolicLink: () => false };
  };
  const readFile = async file => {
    const before = await stat(file), chunks = [];
    for (let offset = 0; offset < before.size; offset += CHUNK) {
      const { data } = await io('read', { path: file, offset, length: Math.min(CHUNK, before.size - offset) });
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length !== Math.min(CHUNK, before.size - offset)) throw Error('Sync file changed during read');
      chunks.push(bytes);
    }
    const after = await stat(file);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw Error('Sync file changed during read');
    return Buffer.concat(chunks);
  };
  return {
    lstat: stat, stat, realpath: async file => { await stat(file); return file; }, access: async file => { await stat(file); }, readFile,
    open: async file => ({ stat: () => stat(file), readFile: () => readFile(file), close: async () => {} }),
    mkdir: async file => {
      try { await stat(file); const error = Error('Sync directory exists'); error.code = 'EEXIST'; throw error; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await io('mkdir', { path: file });
    },
    readdir: async (file, options) => {
      const { entries } = await io('list', { path: file });
      if (!options?.withFileTypes) return entries;
      const result = [];
      for (const name of entries) { const value = await stat(path.join(file, name)); result.push({ name, ...value }); }
      return result;
    },
    writeFile: async (file, data, options) => {
      const bytes = typeof data === 'string' ? Buffer.from(data) : data;
      await io('create', { path: file, exclusive: options?.flag === 'wx' });
      for (let offset = 0; offset < bytes.length; offset += CHUNK) await io('write', { path: file, offset, data: Buffer.from(bytes.subarray(offset, offset + CHUNK)).toString('base64') });
    },
    rename: (file, target) => io('rename', { path: file, target }), unlink: file => io('unlink', { path: file }),
    statfs: async () => ({ bavail: (await io('free')).bytes, bsize: 1 }),
    chmod: async () => { throw Error('Phone sync retains peer executable metadata'); },
  };
}
