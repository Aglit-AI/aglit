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
 * A worker runs the same checks and returns the same result or reason. */
function readBrowserConnection(host: typeof sourceHost, resources: string, profile: string): Promise<Connection> {
  if (process.platform !== 'win32') return host.resolveConnection(profile);
  return new Promise((resolve, reject) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      require(workerData.host).resolveConnection(workerData.profile)
        .then(connection => parentPort.postMessage({ connection }))
        .catch(error => parentPort.postMessage({ reason: String(error && error.message || error) }));
    `, { eval: true, workerData: { host: path.join(resources, 'browser-host.cjs'), profile } });
    const stopped = () => reject(new Error('Browser connection check stopped before it finished.'));
    worker.once('message', (value: { connection?: Connection; reason?: string }) =>
      value.connection ? resolve(value.connection) : reject(new Error(value.reason || 'Browser connection unavailable')));
    worker.once('error', stopped);
    worker.once('exit', stopped);
  });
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
      try {
        if (!await host.wakeRegisteredExtension(profile)) throw original;
        console.warn('[OpenBrowserUse] Chrome extension not connected; opened its page to start it', { reason: reason.slice(0, 80) });
        for (;;) {
          await new Promise(resolve => setTimeout(resolve, 500));
          try {
            // The native host writes its record last. Until it exists there is
            // nothing to verify, so the wait costs no process launches.
            if (!fs.existsSync(path.join(profile, 'open-browser-use', 'connection.json'))) throw original;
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
