import { CUSTOMER_HOST_CONSOLE_ORIGIN, CUSTOMER_HOST_CONSOLE_SETUP } from '../../host-setup-shared/src/contracts/customer-host-console';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { app, BrowserWindow, dialog, Menu } from 'electron';
import { configureCustomerHostProfile, isCustomerControllerPackage } from './customer-host-package';
import { isCustomerHostRuntime } from './customer-host-runtime';
import { createCustomerControllerStorage } from './customer-controller-storage';
import { mountCustomerControllerAccounts } from './customer-controller-accounts';
import { mountCustomerSetup } from './customer-setup-main';
import { mountCustomerWindowsFirstPartySetup } from './customer-windows-setup-main';
import { startCustomerGuestModelSelection } from './customer-guest-model-selection';
import { LocalMacGuestController } from './local-mac-guest';
import { ManagedMacGuestAuthority } from './customer-managed-mac-adoption';
import { readCustomerManagedWindowsHyperV, openCustomerManagedWindowsHyperV, detachCustomerManagedWindowsHyperVViewers } from './customer-windows-managed-hyperv';
import { mountCustomerHostUpdateCustody } from './customer-host-update-custody';
import type { CustomerGuestAuthority } from './customer-mac-guest-provisioning';

/** Fixed signed host controller. The guest supervisor owns application/provider code.
 * Static setup HTML is deliberately public and carries no identity or user metadata. */
async function startController() {
  if (!app.isPackaged || app.isReady() || process.env.NODE_ENV && process.env.NODE_ENV !== 'production' ||
      !isCustomerControllerPackage(process.resourcesPath)) throw new Error('Installed customer controller required');
  process.env.NODE_ENV = 'production';
  if (!configureCustomerHostProfile(app)) throw new Error('Original private controller profile required');
  if (!app.requestSingleInstanceLock()) { app.exit(0); return; }
  const assertRuntime = () => { if (!isCustomerHostRuntime()) throw new Error('Native controller ownership changed'); };
  await app.whenReady(); assertRuntime();
  const assets = new Map<string, { path: string; type: string }>([
    ['/setup/local-employee', { path: 'index.html', type: 'text/html; charset=utf-8' }],
    ['/setup.js', { path: 'setup.js', type: 'application/javascript; charset=utf-8' }],
    ['/setup.css', { path: 'setup.css', type: 'text/css; charset=utf-8' }],
  ]);
  const server = http.createServer((request, response) => {
    const asset = request.method === 'GET' && assets.get(request.url ?? '');
    if (!asset) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    fs.createReadStream(path.join(__dirname, '../renderer', asset.path)).on('error', () => response.destroy()).pipe(response);
  });
  server.headersTimeout = 10000; server.requestTimeout = 15000;
  await new Promise<void>((resolve, reject) => { server.once('error', () => reject(new Error('Local setup unavailable'))); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Local setup unavailable');
  const origin = 'http://127.0.0.1:' + address.port, entry = origin + '/setup/local-employee';
  const window = new BrowserWindow({ title: 'Aglit AI', width: 1000, height: 800, show: false,
    backgroundColor: '#ffffff', webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true,
      preload: path.join(__dirname, 'setup-preload.cjs') } });
  window.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  window.webContents.on('will-navigate', (event, target) => { try { if (target !== entry && new URL(target).origin !== CUSTOMER_HOST_CONSOLE_ORIGIN) event.preventDefault(); } catch { event.preventDefault(); } });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  let setup: ReturnType<typeof mountCustomerSetup> | ReturnType<typeof mountCustomerWindowsFirstPartySetup> | undefined;
  const managed = ManagedMacGuestAuthority.open(assertRuntime);
  const managedWindows = process.platform === 'win32' ? await readCustomerManagedWindowsHyperV() : null;
  const adopted = Boolean(managed || managedWindows);
  let authority: CustomerGuestAuthority | undefined = managed;
  let guestWindow: BrowserWindow | undefined;
  let updating = false;
  let updateCustody: Awaited<ReturnType<typeof mountCustomerHostUpdateCustody>> | undefined;
  const controller = new LocalMacGuestController(() => {}, { resolve: options => {
    if (!authority) throw new Error('Original native guest enrollment required'); return authority.resolve(options);
  } }, () => {
    if (!setup || !('custody' in setup)) throw new Error('Native Tart enrollment required'); return setup.custody.tartExecutable();
  });
  let accounts: ReturnType<typeof mountCustomerControllerAccounts> | undefined;
  const managedViewerCancelled = Symbol('managed-viewer-cancelled');
  let managedWindowsOpening: Promise<boolean> | undefined;
  const openManagedWindows = (): Promise<boolean> => {
    if (updating) return Promise.reject(new Error('Host update already preparing'));
    if (!managedWindows) return Promise.reject(new Error('Original managed Windows enrollment required'));
    if (managedWindowsOpening) return managedWindowsOpening;
    managedWindowsOpening = (async () => {
      try {
        await openCustomerManagedWindowsHyperV(async () => {
          assertRuntime();
          const result = await dialog.showMessageBox(window, { type: 'question', title: 'Open mini computer',
            message: 'Open your existing mini computer?', detail: 'Your apps and work will stay in place.',
            buttons: ['Open mini computer', 'Cancel'], defaultId: 0, cancelId: 1 });
          if (result.response !== 0) throw managedViewerCancelled;
        });
      } catch (error) { if (error === managedViewerCancelled) return false; throw error; }
      window.hide(); return true;
    })().finally(() => { managedWindowsOpening = undefined; });
    return managedWindowsOpening;
  };
  const stopGuest = async () => { const result = await controller.stop(); const owned = guestWindow; guestWindow = undefined; owned?.destroy(); return result; };
  const openGuest = async (options: Parameters<LocalMacGuestController['start']>[0]) => {
    if (updating) throw new Error('Host update already preparing');
    const active = await controller.start(options), guestOrigin = new URL(active.url).origin;
    const owned = new BrowserWindow({ title: 'Aglit AI — Mini computer', width: 1280, height: 800, show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, partition: 'customer-guest-' + Date.now() } });
    guestWindow = owned;
    const allowed = (target: string) => { try { const url = new URL(target); if (url.protocol === 'ws:') url.protocol = 'http:'; return url.origin === guestOrigin; } catch { return false; } };
    if (managed) owned.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      try {
        const url = new URL(details.url);
        // Existing desktop asset helpers assume a fixed local runtime port. Keep
        // those requests inside this VM's tunnel instead of hitting the physical
        // computer's unrelated localhost runtime.
        if (['http:', 'ws:'].includes(url.protocol) && ['127.0.0.1', 'localhost'].includes(url.hostname) &&
            [49117, 49217, managed.options.guestApiPort].includes(Number(url.port)) && !allowed(details.url)) {
          const redirect = new URL(guestOrigin); if (url.protocol === 'ws:') redirect.protocol = 'ws:';
          redirect.pathname = url.pathname; redirect.search = url.search;
          callback({ redirectURL: redirect.href }); return;
        }
        callback({});
      } catch { callback({ cancel: true }); }
    });
    owned.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => callback({ requestHeaders:
      allowed(details.url) ? { ...details.requestHeaders, 'x-aglit-local-guest-token': active.token } : details.requestHeaders }));
    owned.webContents.on('will-navigate', (event, target) => { if (!allowed(target)) event.preventDefault(); });
    owned.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    owned.once('closed', () => { if (guestWindow === owned) { guestWindow = undefined; void controller.stop().catch(() => undefined); } });
    try { await owned.loadURL(active.url); owned.show(); return { success: true, ...active.status }; }
    catch { await stopGuest(); throw new Error('Original mini computer window unavailable'); }
  };
  if (process.platform === 'darwin' && !managed) {
    const storage = createCustomerControllerStorage(app.getPath('userData'), assertRuntime);
    accounts = mountCustomerControllerAccounts(assertRuntime);
    setup = mountCustomerSetup({ storage, accounts, window: () => window.isDestroyed() ? null : window, origin,
      guestModels: startCustomerGuestModelSelection, status: () => controller.getStatus(), startGuest: openGuest, stopGuest,
      focusGuestWindow: async () => { if (!setup || !('custody' in setup) || !guestWindow || guestWindow.isDestroyed()) return false;
        const current = await setup.custody.current(), active = controller.getStatus();
        if (current.state !== 'enrolled' || current.vmId !== active.vmId || active.state === 'stopped') return false;
        guestWindow.show(); guestWindow.focus(); return true; } });
    if (!('authority' in setup)) throw new Error('Native Mac customer authority unavailable'); authority = setup.authority;
  } else if (adopted) { /* Native administrative adoption never mounts fresh setup. */
  } else if (process.platform === 'win32') setup = mountCustomerWindowsFirstPartySetup({ window: () => window.isDestroyed() ? null : window, origin });
  else throw new Error('Supported native host required');
  let closing: Promise<void> | undefined, quitting = false;
  const stopOriginal = async () => {
    let failure: unknown;
    try { if (setup && 'custody' in setup) await setup.custody.cancelFactorySetup(); } catch (error) { failure = error; }
    try { await stopGuest(); } catch (error) { failure = failure ? new AggregateError([failure, error], 'Original VM cleanup did not settle') : error; }
    if (failure) throw failure;
  };
  const cleanup = () => closing ??= (async () => {
    await stopOriginal();
    setup?.dispose(); accounts?.dispose(); server.closeAllConnections();
    await new Promise<void>(resolve => { if (!server.listening) resolve(); else server.close(() => resolve()); });
  })().catch(error => { closing = undefined; throw error; });
  app.on('before-quit', event => { if (quitting) return; event.preventDefault(); void cleanup().then(async () => { await updateCustody?.dispose(); quitting = true; app.quit(); })
    .catch(() => { void dialog.showErrorBox('Mini computer cleanup could not finish', 'Keep Aglit open and stop your mini computer before quitting.'); }); });
  window.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    if (guestWindow && !guestWindow.isDestroyed()) window.hide(); else app.quit();
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Aglit AI', submenu: [{ role: 'about' }, { role: 'separator' }, { role: 'quit' }] },
    { label: 'Mini computer', submenu: [
      { label: 'Show mini computer', click: () => { if (managedWindows) { void openManagedWindows().catch(() => dialog.showErrorBox('Managed desktop unavailable', 'The original mini computer could not be opened.')); return; } if (guestWindow && !guestWindow.isDestroyed()) { guestWindow.show(); guestWindow.focus(); } } },
      { label: 'Reconnect mini computer', visible: Boolean(managed), click: () => { if (managed) void stopGuest().then(() => openGuest(managed.options)).catch(() => dialog.showErrorBox('Managed desktop unavailable', 'The original managed mini computer could not be verified.')); } },
      { label: 'Setup and settings', visible: !adopted, click: () => { if (!window.isDestroyed()) { window.show(); window.focus(); } } },
      { label: adopted ? 'Disconnect mini computer' : 'Stop mini computer', click: () => { if (managedWindows) { app.quit(); return; } void stopOriginal().catch(() => dialog.showErrorBox('Mini computer could not stop', 'Open setup and retry Stop. The original mini computer has been preserved.')); } },
    ] }, { role: 'editMenu' }, { role: 'windowMenu' },
  ]));
  app.on('activate', () => { if (managedWindows) { void openManagedWindows().catch(() => dialog.showErrorBox('Managed desktop unavailable', 'The original mini computer could not be opened.')); return; } if (managed) { if (guestWindow && !guestWindow.isDestroyed()) { guestWindow.show(); guestWindow.focus(); } else void openGuest(managed.options).catch(() => dialog.showErrorBox('Managed desktop unavailable', 'The original managed mini computer could not be verified.')); return; } if (!window.isDestroyed()) { window.show(); window.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('second-instance', () => { if (managedWindows) { void openManagedWindows().catch(() => dialog.showErrorBox('Managed desktop unavailable', 'The original mini computer could not be opened.')); return; } if (managed) { if (guestWindow && !guestWindow.isDestroyed()) { guestWindow.show(); guestWindow.focus(); } return; } if (!window.isDestroyed()) { window.show(); window.focus(); } });
  try {
    if (managed) await openGuest(managed.options);
    else if (managedWindows) { if (!await openManagedWindows()) { await cleanup(); quitting = true; app.quit(); return; } }
    else {
      // Prefer the existing product Console. Setup remains available anonymously
      // from the signed bundle if the network or public route is unavailable.
      let fallingBack = false;
      const fallback = async () => {
        if (fallingBack || window.isDestroyed()) return;
        fallingBack = true;
        try { await window.loadURL(entry); } catch { throw new Error('Bundled setup unavailable'); }
        finally { fallingBack = false; }
      };
      window.webContents.on('did-fail-load', (_event, code, _description, failedUrl, mainFrame) => {
        if (mainFrame && code !== -3 && failedUrl !== entry) void fallback().catch(() => undefined);
      });
      window.webContents.on('did-navigate', (_event, target, statusCode) => {
        if (target !== entry && statusCode >= 400) void fallback().catch(() => undefined);
      });
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([window.loadURL(CUSTOMER_HOST_CONSOLE_SETUP), new Promise<never>((_resolve, reject) => {
          deadline = setTimeout(() => reject(new Error('Console unavailable')), 15000);
        })]);
      } catch { await fallback(); }
      finally { if (deadline) clearTimeout(deadline); }
      window.show();
    }
    if (adopted) updateCustody = await mountCustomerHostUpdateCustody({
      profile: app.getPath('userData'), appData: app.getPath('appData'), resourcesPath: process.resourcesPath,
      adopted, assertRuntime,
      prepare: async () => {
        assertRuntime();
        if (updating || managedWindowsOpening || controller.getStatus().state === 'starting')
          throw new Error('Original managed viewer remains busy');
        updating = true;
        try {
        // The administrative adoption capability never owns VM lifetime. Update
        // shutdown is separate from fresh setup cancellation and ordinary Quit.
        if (managed) { await controller.detachManagedForUpdate(); const owned=guestWindow;guestWindow=undefined;owned?.destroy(); }
        if (managedWindows) await detachCustomerManagedWindowsHyperVViewers();
        await cleanup();
        } catch (error) { updating=false; throw error; }
      },
      exitAfterAcknowledgement: async () => { quitting = true; app.quit(); },
    });
  }
  catch { await cleanup(); throw new Error('Local setup could not open'); }
}
void startController().catch(() => { dialog.showErrorBox('Aglit setup unavailable', 'The installed controller or its verified guest baseline could not be opened.'); app.exit(1); });
