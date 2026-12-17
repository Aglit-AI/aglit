import fs from 'node:fs';
import path from 'node:path';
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
  const { host } = browserExtensionRuntime();
  const profile = PathManager.getUserDataPath();
  try { return await host.resolveConnection(profile); }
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
            const connection = await host.resolveConnection(profile);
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
