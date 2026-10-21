import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { DeviceHostedSiteRoute } from '@aglit-ai/types';
import schema from '@aglit-ai/types/schema/private-sites-runtime.schema.json';
import type { FileStorageManager } from './file-storage-manager';

const MAX_BYTES = 32 * 1024;
const unavailable = () => new Error('Private site configuration unavailable');
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, expected: readonly string[]) =>
  Object.keys(value).length === expected.length && Object.keys(value).every(key => expected.includes(key));

/** The closed local schema adds device equality and uniqueness, neither of which grants access. */
export function parsePrivateSitesRuntimeConfig(text: string, deviceId: string): readonly DeviceHostedSiteRoute[] {
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) throw unavailable();
  const value: unknown = JSON.parse(text);
  // JSON.parse accepts duplicate (including escaped) keys. Reject them before using any value.
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}\[\]:]/g) ?? [];
  const stack: Array<Set<string> | null> = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '{') stack.push(new Set());
    else if (token === '[') stack.push(null);
    else if (token === '}' || token === ']') stack.pop();
    else if (token.startsWith('"') && tokens[index + 1] === ':') {
      const seen = stack[stack.length - 1];
      const key = JSON.parse(token) as string;
      if (!seen || seen.has(key)) throw unavailable();
      seen.add(key);
    }
  }
  if (!object(value) || !keys(value, schema.required) ||
      value.kind !== schema.properties.kind.const || value.version !== schema.properties.version.const ||
      typeof value.deviceId !== 'string' || value.deviceId.length < schema.properties.deviceId.minLength ||
      value.deviceId.length > schema.properties.deviceId.maxLength || value.deviceId !== deviceId ||
      !Array.isArray(value.sites) || value.sites.length > schema.properties.sites.maxItems) throw unavailable();
  const names = new Set<string>();
  const rowSchema = schema.properties.sites.items;
  const namePattern = new RegExp(rowSchema.properties.name.pattern);
  return Object.freeze(value.sites.map(site => {
    if (!object(site) || !keys(site, rowSchema.required) ||
        typeof site.name !== 'string' || !namePattern.test(site.name) || names.has(site.name) ||
        typeof site.port !== 'number' || !Number.isInteger(site.port) ||
        site.port < rowSchema.properties.port.minimum || site.port > rowSchema.properties.port.maximum) throw unavailable();
    names.add(site.name);
    return Object.freeze({ name: site.name, port: site.port, deviceId });
  }));
}

const stamp = (stat: fs.Stats) =>
  [stat.dev, stat.ino, stat.mode, stat.uid, stat.nlink, stat.size, stat.mtimeMs, stat.ctimeMs, stat.birthtimeMs].join(':');
// Windows path and fd projections can differ in mode/ctime. Bind common object
// identity, then independently require each full projection to remain unchanged.
const fileIdentity = (stat: fs.Stats) =>
  [stat.dev, stat.ino, stat.nlink, stat.size, stat.mtimeMs, stat.birthtimeMs].join(':');
const directoryStamp = (stat: fs.Stats) => [stat.dev, stat.ino, stat.mode, stat.uid].join(':');
const canonical = (file: string) => {
  const actual = fs.realpathSync(file);
  return process.platform === 'win32' ? actual.toLowerCase() === file.toLowerCase() : actual === file;
};

/** Read only the owner-installed allowlist. This never creates, repairs or imports configuration. */
export function readPrivateSitesRuntimeConfig(
  storage: Pick<FileStorageManager, 'userDataPath' | 'getFullFilePath'>, deviceId: string
): readonly DeviceHostedSiteRoute[] {
  const profile = path.resolve(storage.userDataPath);
  const directory = path.join(profile, 'config');
  const file = storage.getFullFilePath(['config', 'private-sites.json'], { ensureParent: false });
  if (file !== path.join(directory, 'private-sites.json')) throw unavailable();
  const prove = () => {
    if (![profile, directory, file].every(canonical)) throw unavailable();
    const parents = [profile, directory].map(parent => fs.lstatSync(parent));
    const current = fs.lstatSync(file);
    if (parents.some(stat => !stat.isDirectory() || stat.isSymbolicLink()) ||
        !current.isFile() || current.isSymbolicLink() || current.nlink !== 1 ||
        current.size < 1 || current.size > MAX_BYTES) throw unavailable();
    if (process.platform === 'win32') {
      // Reuse the existing native SID/DACL verifier; Node mode bits are not Windows ACLs.
      require('../deploy/runtime-release-windows-custody.cjs').verify(directory, profile, { file });
    } else {
      const uid = process.getuid?.();
      if (uid === undefined || [...parents, current].some(stat => stat.uid !== uid || (stat.mode & 0o077))) throw unavailable();
      if (process.platform === 'darwin') {
        const acl = execFileSync('/bin/ls', ['-lde', profile, directory, file],
          { encoding: 'utf8', timeout: 5000, maxBuffer: 16384 });
        if (acl.split('\n').some(line => /^\s*\d+:.*\ballow\b/.test(line))) throw unavailable();
      }
    }
    return { parents: parents.map(directoryStamp).join('|'), file: stamp(current), identity: fileIdentity(current) };
  };
  const before = prove();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const held = fs.fstatSync(fd);
    if (!held.isFile() || held.nlink !== 1 || fileIdentity(held) !== before.identity) throw unavailable();
    const heldStamp = stamp(held);
    const bytes = Buffer.alloc(held.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = fs.readSync(fd, bytes, length, bytes.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length !== held.size || stamp(fs.fstatSync(fd)) !== heldStamp) throw unavailable();
    const after = prove();
    if (before.file !== after.file || before.parents !== after.parents ||
        after.identity !== before.identity || stamp(fs.fstatSync(fd)) !== heldStamp) throw unavailable();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    return parsePrivateSitesRuntimeConfig(text, deviceId);
  } finally { fs.closeSync(fd); }
}
