import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import type { IncomingHttpHeaders } from 'http';
import { resolveLocalSdkConfigPath as resolveSdkConfigPath } from '@aglit-ai/sdk';

// Request objects are marked only by the credential-validating middleware.
const authenticatedRequests = new WeakSet<object>();
export const markAuthenticatedLocalSdkRequest = (request: object): void => {
  authenticatedRequests.add(request);
};
export const isAuthenticatedLocalSdkRequest = (request: object): boolean =>
  authenticatedRequests.has(request);

export const LOCAL_SDK_HTTP_AUTHORIZATION_HEADER = 'x-aglit-sdk-authorization';
/** Sent by the app's own window and by requests the app forwards to its local API. */
export const LOCAL_APP_AUTHORIZATION_HEADER = 'x-aglit-app-authorization';

export const resolveLocalSdkConfigPath = (): string =>
  resolveSdkConfigPath(process.env.AGLIT_API_SDK_IPC_CONFIG_PATH?.trim());

// A fresh supervised generation mints the shared credential before it can pass
// HTTP readiness. Active socket discovery is published only after promotion.
// Read that credential only when discovery is absent, never when it is invalid.
const readBootstrapToken = (configPath: string): string | null => {
  try {
    const canonicalConfigPath = resolveSdkConfigPath();
    if (process.platform === 'win32'
      ? configPath.toLowerCase() !== canonicalConfigPath.toLowerCase()
      : configPath !== canonicalConfigPath) return null;
    if (path.basename(configPath) !== 'sdk-ipc.json' ||
        path.basename(path.dirname(configPath)) !== 'ipc') return null;
    try {
      fs.lstatSync(configPath);
      return null; // Includes dangling discovery symlinks.
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    }
    const directory = path.dirname(configPath);
    const profile = path.dirname(directory);
    const file = path.join(directory, 'sdk-token.json');
    const stamp = (stat: fs.Stats) =>
      [stat.dev, stat.ino, stat.nlink, stat.size, stat.mtimeMs, stat.birthtimeMs].join(':');
    const prove = () => {
      const entries = [profile, directory, file];
      const stats = entries.map(entry => {
        const actual = fs.realpathSync(entry);
        if (process.platform === 'win32'
          ? actual.toLowerCase() !== entry.toLowerCase() : actual !== entry) throw new Error();
        return fs.lstatSync(entry);
      });
      const current = stats[2];
      if (stats.slice(0, 2).some(stat => !stat.isDirectory() || stat.isSymbolicLink()) ||
          !current.isFile() || current.isSymbolicLink() || current.nlink !== 1 ||
          current.size < 1 || current.size > 32 * 1024) throw new Error();
      if (process.platform === 'win32') {
        require('../deploy/runtime-release-windows-custody.cjs').verify(directory, profile, { file });
      } else {
        const uid = process.getuid?.();
        if (uid === undefined || stats.some(stat => stat.uid !== uid || (stat.mode & 0o077))) throw new Error();
        if (process.platform === 'darwin') {
          const acl = execFileSync('/bin/ls', ['-lde', ...entries], {
            encoding: 'utf8', timeout: 5000, maxBuffer: 16384, windowsHide: true,
          });
          if (acl.split('\n').some(line => /^\s*\d+:.*\ballow\b/.test(line))) throw new Error();
        }
      }
      return {
        file: stamp(current),
        directories: stats.slice(0, 2).map(stat => [stat.dev, stat.ino, stat.mode, stat.uid].join(':')).join('|'),
      };
    };
    const before = prove();
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const held = fs.fstatSync(fd);
      if (!held.isFile() || held.nlink !== 1 || stamp(held) !== before.file) return null;
      const heldStamp = [stamp(held), held.mode, held.uid, held.ctimeMs].join(':');
      const bytes = Buffer.alloc(held.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
        if (!count) break;
        length += count;
      }
      const after = prove();
      const finalHeld = fs.fstatSync(fd);
      if (length !== held.size || [stamp(finalHeld), finalHeld.mode, finalHeld.uid, finalHeld.ctimeMs].join(':') !== heldStamp ||
          after.file !== before.file || after.directories !== before.directories) return null;
      // Discovery appearing during admission must be used on the next read.
      try { fs.lstatSync(configPath); return null; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null; }
      const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
      const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
      return token && !/[\r\n]/.test(token) ? token : null;
    } finally { fs.closeSync(fd); }
  } catch { return null; }
};

export const readLocalSdkAuthorizationToken = (configPath = resolveLocalSdkConfigPath()): string | null => {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      token?: unknown;
    };
    return typeof parsed.token === 'string' && parsed.token.trim() ? parsed.token.trim() : null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? readBootstrapToken(configPath) : null;
  }
};

const matchesCredential = (
  headers: IncomingHttpHeaders,
  header: string,
  readExpected: () => string | null
): boolean => {
  const raw = headers[header];
  const provided = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? '';
  if (!provided) return false;
  const expected = readExpected();
  if (!expected) return false;
  const providedBuffer = Buffer.from(provided, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return (
    providedBuffer.length === expectedBuffer.length &&
    crypto.timingSafeEqual(providedBuffer, expectedBuffer)
  );
};

export const hasValidLocalSdkHttpAuthorization = (headers: IncomingHttpHeaders): boolean =>
  matchesCredential(headers, LOCAL_SDK_HTTP_AUTHORIZATION_HEADER, readLocalSdkAuthorizationToken);

// Derived from the SDK token, so every runtime generation and the supervisor agree on it.
// It proves only that the app sent or forwarded the request. It is never accepted where a
// route requires the SDK credential, which carries operator powers.
const readLocalAppAuthorization = (): string | null => {
  const token = readLocalSdkAuthorizationToken();
  return token ? crypto.createHmac('sha256', token).update('aglit-local-app-v1').digest('base64url') : null;
};

export const hasValidLocalAppAuthorization = (headers: IncomingHttpHeaders): boolean =>
  matchesCredential(headers, LOCAL_APP_AUTHORIZATION_HEADER, readLocalAppAuthorization);

/** Empty when no credential is published yet; the local API then refuses and logs the request. */
export const getLocalAppAuthorizationHeaders = (): Record<string, string> => {
  const value = readLocalAppAuthorization();
  return value ? { [LOCAL_APP_AUTHORIZATION_HEADER]: value } : {};
};

/** Marks an authenticated forwarded request. A value supplied by the original caller is replaced. */
export const withLocalAppAuthorization = (headers: Record<string, string>): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(headers).filter(([name]) =>
    name.toLowerCase() !== LOCAL_APP_AUTHORIZATION_HEADER)),
  ...getLocalAppAuthorizationHeaders(),
});

export const getLocalSdkAuthorizationHeaders = (): Record<string, string> => {
  const token = readLocalSdkAuthorizationToken();
  if (!token) throw new Error('Local SDK authorization is unavailable');
  return { [LOCAL_SDK_HTTP_AUTHORIZATION_HEADER]: token };
};
