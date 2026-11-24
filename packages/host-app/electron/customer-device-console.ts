import { BrowserWindow } from 'electron';
import { isCustomerConsoleSignInNavigation } from './customer-console-navigation';

/** Optional account access uses the ordinary authenticated Console, never local VM authority. */
export async function openCustomerDeviceConsole(assertOwner: () => Promise<unknown> | unknown) {
  await assertOwner();
  const origin = 'https://console.aglit.ai';
  const window = new BrowserWindow({ title: 'Aglit Mini Computer — My devices', width: 1100, height: 800,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true } });
  window.webContents.on('will-navigate', (event, target) => {
    try { if (new URL(target).origin !== origin && !isCustomerConsoleSignInNavigation(window.webContents.getURL(), target)) event.preventDefault(); }
    catch { event.preventDefault(); }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  try { await window.loadURL(origin + '/'); await assertOwner(); window.show(); }
  catch { window.destroy(); throw new Error('My devices unavailable'); }
  return { success: true };
}
