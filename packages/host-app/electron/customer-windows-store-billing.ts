import fs from 'node:fs';
import path from 'node:path';
import releasePolicy from '../../host-setup-shared/src/billing/release-policy.json';
import net from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { CUSTOMER_HOST_CONSOLE_ORIGIN } from '../../host-setup-shared/src/contracts/customer-host-console';
import { parseWindowsStoreBillingRequest, WINDOWS_STORE_PRODUCTS, type WindowsStoreBillingResult } from '../../host-setup-shared/src/contracts/windows-store-billing';
import { customerWindowsStoreMode } from '../../desktop-app/electron/customer-host-package';

/** Store billing is a separate normal-user package application. Hyper-V elevation never enters checkout. */
export function mountCustomerWindowsStoreBilling(options: { window: () => BrowserWindow | null; assertOwner: () => Promise<unknown> }) {
  let closed = false, pending = false;
  const cleanup = new Set<() => void>();
  const allowed = async (event: IpcMainInvokeEvent) => {
    const window = options.window();
    if (closed || !window || window.isDestroyed() || event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame || new URL(event.senderFrame.url).origin !== CUSTOMER_HOST_CONSOLE_ORIGIN)
      throw new Error('Use the signed-in Aglit app to manage subscriptions');
    await options.assertOwner();
  };
  const links = { apple: 'https://apps.apple.com/account/subscriptions', google: 'https://play.google.com/store/account/subscriptions', microsoft: 'https://account.microsoft.com/services', eula: 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/', microsoftTerms: 'https://www.microsoft.com/store/b/terms-of-sale', terms: 'https://aglit.ai/terms/', privacy: 'https://aglit.ai/privacy/' } as const;
  ipcMain.handle('customer-subscription-link-v1', async (event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join(',') !== 'link') throw new Error('Invalid subscription link');
    const link = (input as { link?: unknown }).link;
    if (typeof link !== 'string' || !Object.hasOwn(links, link)) throw new Error('Invalid subscription link');
    await allowed(event);
    await shell.openExternal(links[link as keyof typeof links]);
  });
  ipcMain.handle('customer-windows-store-billing-v1', async (event, value: unknown): Promise<WindowsStoreBillingResult> => {
    const request = parseWindowsStoreBillingRequest(value);
    await allowed(event);
    if (customerWindowsStoreMode() !== 'store') throw new Error('Install Aglit from Microsoft Store to purchase or restore a Windows subscription');
    if (!releasePolicy.purchasesEnabled && (request.action === 'catalog' || request.action === 'purchase')) throw new Error('New subscription purchases are currently disabled.');
    if (pending) throw new Error('A Store request is already in progress');
    pending = true;
    try {
      const executable = path.join(process.resourcesPath, 'store-billing', 'AglitStoreBilling.exe');
      const stat = fs.lstatSync(executable);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) throw new Error('The installed Store billing component is unavailable');
      const id = randomUUID(), nonce = randomBytes(32).toString('hex');
      const result = await new Promise<WindowsStoreBillingResult>((resolve, reject) => {
        let socket: net.Socket | undefined, launcher: ReturnType<typeof execFile> | undefined, finished = false, ready = false, buffer = '';
        const server = net.createServer();
        const stop = () => { clearTimeout(timer); socket?.destroy(); server.close(() => {}); launcher?.kill(); cleanup.delete(cancel); };
        const complete = (error?: Error, result?: WindowsStoreBillingResult) => {
          if (finished) return; finished = true; stop(); error ? reject(error) : resolve(result!);
        };
        const cancel = () => complete(new Error('Store request cancelled'));
        cleanup.add(cancel);
        const timer = setTimeout(() => complete(new Error('Microsoft Store did not respond. Try again.')), request.action === 'purchase' ? 600000 : 30000);
        server.maxConnections = 1;
        server.on('error', () => complete(new Error('Unable to connect to Microsoft Store')));
        server.on('connection', client => {
          if (socket || finished) { client.destroy(); return; }
          socket = client;
          client.setEncoding('utf8');
          client.on('error', () => complete(new Error('Microsoft Store connection ended')));
          client.on('end', () => { if (!finished) complete(new Error('Microsoft Store connection ended')); });
          client.on('data', chunk => {
            buffer += chunk;
            if (Buffer.byteLength(buffer) > 32768) { complete(new Error('Invalid Store response')); return; }
            let newline: number;
            while ((newline = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
              let reply: Record<string, unknown>;
              try { reply = JSON.parse(line); } catch { complete(new Error('Invalid Store response')); return; }
              if (!reply || typeof reply !== 'object' || Array.isArray(reply) || reply.nonce !== nonce) { complete(new Error('Invalid Store response')); return; }
              if (!ready) {
                if (reply.ready !== true || Object.keys(reply).sort().join(',') !== 'nonce,ready') { complete(new Error('Invalid Store response')); return; }
                ready = true; client.write(JSON.stringify(request) + '\n'); continue;
              }
              if (reply.ok !== true) { complete(new Error('Microsoft Store is unavailable. Check Store sign-in and try again.')); return; }
              if (Object.keys(reply).some(key => !['nonce', 'ok', 'price', 'trialAvailable', 'plan', 'storeId', 'billingPeriod', 'storeKey', 'cancelled'].includes(key))) { complete(new Error('Invalid Store response')); return; }
              if (request.action === 'catalog') {
                const plan = request.plan ?? 'monthly', product = WINDOWS_STORE_PRODUCTS[plan];
                if (reply.plan !== plan || reply.storeId !== product.storeId || reply.billingPeriod !== product.billingPeriod || typeof reply.price !== 'string' || !reply.price.trim() || reply.price.length > 256 || typeof reply.trialAvailable !== 'boolean') { complete(new Error('Selected subscription unavailable in Microsoft Store')); return; }
                complete(undefined, { price: reply.price, trialAvailable: reply.trialAvailable, plan, storeId: product.storeId, billingPeriod: product.billingPeriod });
              } else if (reply.cancelled === true) complete(undefined, { cancelled: true });
              else if (typeof reply.storeKey === 'string' && reply.storeKey.length > 0 && reply.storeKey.length <= 16384) complete(undefined, { storeKey: reply.storeKey });
              else complete(new Error('Store purchase details are unavailable. Try Restore purchases.'));
            }
          });
        });
        server.listen('\\\\.\\pipe\\aglit-store-billing-' + id, () => {
          launcher = execFile(executable, ['--activate', id, nonce], { windowsHide: true, timeout: 15000, maxBuffer: 1024 }, error => {
            if (error) complete(new Error('Unable to open the normal-user Store billing component'));
          });
        });
      });
      await allowed(event);
      return result;
    } finally { pending = false; }
  });
  return { dispose() { closed = true; for (const cancel of cleanup) cancel(); ipcMain.removeHandler('customer-windows-store-billing-v1'); ipcMain.removeHandler('customer-subscription-link-v1'); } };
}
