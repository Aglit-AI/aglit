import fs from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import type { CustomerHostPlatformAdapter } from '../../host-setup-shared/src/contracts/customer-host-platform-adapter';

/** Bounded native inspection of the current development profile. No credentials,
 * guest input, creation, account import or successful lifecycle mutation.
 */
export async function inspectDevelopmentPlatformAdapter(adapter: CustomerHostPlatformAdapter,
  window: BrowserWindow, profile: string) {
  if (app.isPackaged || !backgroundDevelopment || !process.argv.includes('--capture-setup')) return;
  const inspection = new AbortController();
  const stop = () => inspection.abort(); app.once('before-quit', stop);
  try {
    if (window.isVisible()) throw Error('Hidden development inspection required');
    const computers = await adapter.listComputers(); inspection.signal.throwIfAborted();
    const observations = [];
    for (const computer of computers) {
      const setup = await adapter.getSetupState(computer.id, inspection.signal);
      observations.push({ id: computer.id, platform: computer.platform, controls: computer.controls,
        setup: setup.vm.state, configuration: setup.vm.configuration?.state ?? null,
        nativeValidation: setup.vm.nativeValidation?.state ?? null });
    }
    let foreignRejected = false, abortedRejected = false;
    try { await adapter.shutdownComputer('unowned-development-probe', inspection.signal); }
    catch (error) { foreignRejected = error instanceof Error && error.message === 'Original native computer required'; }
    const aborted = new AbortController(); aborted.abort();
    try { await adapter.getSetupState(computers[0]?.id ?? 'primary', aborted.signal); }
    catch (error) { abortedRejected = error instanceof Error && error.name === 'AbortError'; }
    inspection.signal.throwIfAborted();
    fs.writeFileSync(path.join(profile, 'development-platform-adapter-' + Date.now() + '.json'), JSON.stringify({
      kind: 'aglit-development-platform-adapter-v1', version: adapter.version, platform: adapter.platform,
      hidden: !window.isVisible(), foreignRejected, abortedRejected, computers: observations,
    }), { flag: 'wx', mode: 0o600 });
    console.log('Background native platform adapter inspection saved');
  } catch { if (!inspection.signal.aborted) console.warn('Background native platform adapter inspection unavailable'); }
  finally { app.removeListener('before-quit', stop); }
}

export const backgroundDevelopment = process.argv.includes('--background');
// The development wrapper asks the native owner to quit normally. Killing
// Electron on Windows skips its owned-VM shutdown boundary.
if (process.send && !app.isPackaged) {
  process.on('message', message => {
    if (message && typeof message === 'object' && Object.keys(message).join(',') === 'kind' &&
        (message as { kind?: unknown }).kind === 'aglit-host-development-quit-v1') app.quit();
  });
}
export function boundBackgroundDevelopment(window: BrowserWindow, profile: string, entry: string) {
  if (!backgroundDevelopment) return;
  const at = process.argv.indexOf('--duration-ms');
  const duration = at < 0 ? 60000 : Number(process.argv[at + 1]);
  if (!Number.isSafeInteger(duration) || duration < 20000 || duration > 3600000 || app.isPackaged)
    throw Error('Bounded unpackaged development required');
  const expiry = setTimeout(() => app.quit(), duration);
  if (process.argv.includes('--capture-setup')) {
    // Read-only capture of this hidden local setup renderer. Never activate the
    // window, synthesize input or capture a connected guest/account page.
    const captureDeadline = Date.now() + duration - 5000;
    let capture: ReturnType<typeof setTimeout>;
    const captureSetup = async () => {
      if (window.isDestroyed() || window.webContents.getURL() !== entry) return;
      // Native custody probes can outlast initial rendering. Wait for this
      // setup page's controls or its error, without clicking or focusing it.
      const ready = await window.webContents.executeJavaScript("Boolean([...document.querySelectorAll('section input, section button')].some(control => control.getClientRects().length && !control.matches(':disabled')) || document.querySelector('[role=\"alert\"]'))").catch(() => false);
      if (!ready && Date.now() < captureDeadline) { capture = setTimeout(() => { void captureSetup(); }, 2000); return; }
      if (window.isDestroyed() || window.webContents.getURL() !== entry) return;
      await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true}).then(image => {
        if (window.isDestroyed() || window.webContents.getURL() !== entry) return;
        const file = path.join(profile, 'development-setup-' + Date.now() + '.png');
        fs.writeFileSync(file, image.toPNG(), { flag: 'wx', mode: 0o600 });
        console.log('Background local setup capture saved');
      }).catch(() => console.warn('Background setup capture unavailable'));
    };
    capture = setTimeout(() => { void captureSetup(); }, Math.min(15000, duration - 5000));
    app.once('will-quit', () => clearTimeout(capture));
  }
  app.once('will-quit', () => clearTimeout(expiry));
}
