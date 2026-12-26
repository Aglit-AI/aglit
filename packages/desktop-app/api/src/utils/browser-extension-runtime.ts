import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type * as sourceHost from '../../../../chrome-extension/browser-host.cjs';
import type { prepare as sourcePrepare } from '../../../../chrome-extension/managed-unpacked.cjs';
import { PathManager } from './path-manager';

/** Inspect the same helper the package installs; scoped apps cannot fall back to production. */
export function browserExtensionRuntime() {
  const environment = process.env.AGLIT_DESKTOP_ENVIRONMENT;
  if (environment && !['dev', 'staging'].includes(environment))
    throw new Error('Explicit Dev or Staging browser environment required.');
  const scoped = Boolean(environment);
  const resources = path.join(PathManager.getAppInstallationPath(), 'chrome-extension');
  if (fs.existsSync(path.join(resources, 'browser-host.cjs'))) {
    const manifest = JSON.parse(fs.readFileSync(path.join(resources, 'manifest.json'), 'utf8'));
    const host = require(path.join(resources, 'browser-host.cjs')) as typeof sourceHost & { nativeHost: string };
    const nativeHost = 'ai.aglit.browser_use' + (scoped ? '.' + environment : '');
    const expectedName = scoped ? 'Aglit Browser Use (' + (environment === 'dev' ? 'Dev' : 'Staging') + ')' : null;
    if (host.nativeHost !== nativeHost || expectedName && manifest.name !== expectedName)
      throw new Error('Packaged browser extension environment mismatch.');
    const { prepare } = require(path.join(resources, 'managed-unpacked.cjs')) as { prepare: typeof sourcePrepare };
    return { host, prepare, resources, scoped: scoped, nativeHost };
  }
  if (scoped) throw new Error('Scoped Desktop browser setup requires its built environment package.');
  const workspace = process.env.AGLIT_DEV_SOURCE_ROOT || PathManager.findWorkspaceRoot();
  if (!workspace) throw new Error('Original browser extension source is unavailable.');
  const source = path.join(workspace, 'packages/chrome-extension');
  return { host: require(path.join(source, 'browser-host.cjs')) as typeof sourceHost,
    prepare: require(path.join(source, 'managed-unpacked.cjs')).prepare as typeof sourcePrepare,
    resources: source, scoped: false, nativeHost: 'ai.aglit.browser_use' };
}

type Connection = Awaited<ReturnType<typeof sourceHost.resolveConnection>>;

/** One verified read of the registered connection. On Windows the host proves
 * the directory, record, pipe and Chrome signature with four synchronous
 * PowerShell runs: 2.5 to 3.6 seconds on Eglit, longer in a VM. On the caller's
 * thread that froze chats, streams and the relay for every new browser session.
 * A worker runs the same checks and returns the same result or reason.
 *
 * The tray asks every refresh and each chat asks again, so an idle Windows
 * computer ran these four processes about every twenty seconds. A verified
 * connection is reused for five minutes while its record is the same file with
 * the same size, mtime and ctime (new content or a new ACL moves one of them),
 * holds the same token, and both its native host and Chrome are still running.
 * Anything else runs the full verification again. */
const WINDOWS_CONNECTION_REUSE_MS = 300_000;
const WINDOWS_CONNECTION_RENEW_MS = 180_000;
let verifiedConnection: { stamp: string; connection: Connection; at: number } | undefined;
const connectionRecord = (profile: string) => path.join(profile, 'open-browser-use', 'connection.json');
function connectionRecordStamp(profile: string): string | undefined {
  try {
    const stat = fs.lstatSync(connectionRecord(profile));
    return stat.isFile() ? JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]) : undefined;
  } catch { return undefined; }
}
function processRunning(pid: unknown): boolean {
  if (!Number.isSafeInteger(pid) || Number(pid) <= 0) return false;
  try { process.kill(Number(pid), 0); return true; } catch { return false; }
}
function reusableConnection(profile: string): Connection | undefined {
  const held = verifiedConnection;
  if (!held) return undefined;
  const age = Date.now() - held.at;
  if (age < 0 || age >= WINDOWS_CONNECTION_REUSE_MS || connectionRecordStamp(profile) !== held.stamp) return undefined;
  try {
    const value = JSON.parse(fs.readFileSync(connectionRecord(profile), 'utf8')) as { token?: unknown; pid?: unknown; browserPid?: unknown };
    return value.token === held.connection.token && value.browserPid === held.connection.browser.pid &&
      processRunning(value.pid) && processRunning(value.browserPid) ? held.connection : undefined;
  } catch { return undefined; }
}
// Callers that arrive during a check share it instead of starting four more processes.
let pendingVerification: { profile: string; promise: Promise<Connection> } | undefined;
function verifyBrowserConnection(resources: string, profile: string): Promise<Connection> {
  if (pendingVerification?.profile === profile) return pendingVerification.promise;
  const stamp = connectionRecordStamp(profile);
  const promise = new Promise<Connection>((resolve, reject) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      require(workerData.host).resolveConnection(workerData.profile)
        .then(connection => parentPort.postMessage({ connection }))
        .catch(error => parentPort.postMessage({ reason: String(error && error.message || error) }));
    `, { eval: true, workerData: { host: path.join(resources, 'browser-host.cjs'), profile } });
    const stopped = () => reject(new Error('Browser connection check stopped before it finished.'));
    worker.once('message', (value: { connection?: Connection; reason?: string }) => {
      if (!value.connection) {
        // A failed check also ends any reuse of the earlier proof.
        verifiedConnection = undefined;
        return reject(new Error(value.reason || 'Browser connection unavailable'));
      }
      if (stamp && connectionRecordStamp(profile) === stamp) verifiedConnection = { stamp, connection: value.connection, at: Date.now() };
      resolve(value.connection);
    });
    worker.once('error', stopped);
    worker.once('exit', stopped);
  }).finally(() => { if (pendingVerification?.promise === promise) pendingVerification = undefined; });
  pendingVerification = { profile, promise };
  return promise;
}
function readBrowserConnection(host: typeof sourceHost, resources: string, profile: string, renewEarly = false): Promise<Connection> {
  if (process.platform !== 'win32') return host.resolveConnection(profile);
  const reusable = reusableConnection(profile);
  if (reusable) {
    // The periodic status probe renews the proof in the background before it
    // expires, so a browser step in a chat does not wait about 7 seconds for it.
    if (renewEarly && verifiedConnection && Date.now() - verifiedConnection.at >= WINDOWS_CONNECTION_RENEW_MS)
      verifyBrowserConnection(resources, profile).catch(() => {});
    return Promise.resolve(reusable);
  }
  verifiedConnection = undefined;
  return verifyBrowserConnection(resources, profile);
}
// On Windows, Chrome can apply a staged Store update before starting the native
// host. Registration took 49 seconds on a cold start. Wait for the same wake
// before dispatching the first browser action, without launching Chrome again.
const BROWSER_WAKE_WAIT_MS = process.platform === 'win32' ? 60_000 : 15_000;
const BROWSER_WAKE_RETRY_AFTER_MS = 60_000;
let pendingBrowserWake: Promise<Connection> | undefined;
let browserWakeFailedAt = 0;

/** Chrome stops an idle extension worker, and its native host exits with it.
 * Nothing restarts either until Chrome sees a browser event, so an idle Chrome
 * stays disconnected. Start the registered extension and wait for its host
 * rather than fail the browser call. Calls share one attempt. */
/** One verified read with no wake: status probes must not open Chrome pages. */
export async function readRegisteredBrowserConnection(): Promise<Connection> {
  const profile = PathManager.getUserDataPath();
  if (process.platform === 'win32') {
    // Chrome writes the record last. When disconnected, even a directory
    // check launches PowerShell and compiles C# on every tray refresh.
    // Only short-circuit absence. Never accept a connection on metadata.
    try { await fs.promises.lstat(connectionRecord(profile)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      verifiedConnection = undefined;
      throw new Error('Aglit browser extension is not connected.');
    }
  }
  const { host, resources } = browserExtensionRuntime();
  return readBrowserConnection(host, resources, profile, true);
}

export async function resolveBrowserConnection(): Promise<Connection> {
  const { host, resources } = browserExtensionRuntime();
  const profile = PathManager.getUserDataPath();
  try { return await readBrowserConnection(host, resources, profile); }
  catch (original) {
    const reason = original instanceof Error ? original.message : String(original);
    if (!/^Aglit browser (?:extension is not connected|registration is stale)/.test(reason) ||
        Date.now() - browserWakeFailedAt < BROWSER_WAKE_RETRY_AFTER_MS) throw original;
    return pendingBrowserWake ??= (async () => {
      const started = Date.now();
      // A stale registration leaves the previous native host's record on disk. Verifying it again
      // can only fail, and each pass launches four PowerShell processes that compile C# while the
      // new host is starting with five of its own. On a Windows mini computer that wait took 61
      // seconds, with the record written after 54. Verify when the record changes, and otherwise
      // only every 15 seconds.
      const record = path.join(profile, 'open-browser-use', 'connection.json');
      const stamp = () => { try { const s = fs.statSync(record); return s.mtimeMs + ':' + s.size; } catch { return undefined; } };
      const staleRecord = stamp();
      let verifiedAt = started;
      try {
        if (!await host.wakeRegisteredExtension(profile)) throw original;
        console.warn('[OpenBrowserUse] Chrome extension not connected; opened its page to start it', { reason: reason.slice(0, 80) });
        for (;;) {
          await new Promise(resolve => setTimeout(resolve, 500));
          try {
            // The native host writes its record last. Until it exists there is
            // nothing to verify, so the wait costs no process launches.
            const current = stamp();
            if (current === undefined) throw original;
            if (current === staleRecord && Date.now() - verifiedAt < 15_000) throw original;
            verifiedAt = Date.now();
            const connection = await readBrowserConnection(host, resources, profile);
            console.warn('[OpenBrowserUse] Chrome extension connected after start', { waitedMs: Date.now() - started });
            return connection;
          } catch (error) {
            if (Date.now() - started < BROWSER_WAKE_WAIT_MS) continue;
            console.warn('[OpenBrowserUse] Chrome extension did not connect after start', { waitedMs: Date.now() - started,
              reason: (error instanceof Error ? error.message : String(error)).slice(0, 80) });
            throw original;
          }
        }
      } catch (error) {
        browserWakeFailedAt = Date.now();
        if (error !== original) console.warn('[OpenBrowserUse] Chrome extension start failed', {
          reason: (error instanceof Error ? error.message : String(error)).slice(0, 160) });
        throw original;
      }
    })().finally(() => { pendingBrowserWake = undefined; });
  }
}
