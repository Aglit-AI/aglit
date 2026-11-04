import fs from 'node:fs';
import path from 'node:path';
import releasePolicy from '../../host-setup-shared/src/billing/release-policy.json';
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { CUSTOMER_HOST_CONSOLE_ORIGIN } from '../../host-setup-shared/src/contracts/customer-host-console';
import { parseMacStoreBillingRequest, type MacStoreBillingRequest, type MacStoreBillingResult } from '../../host-setup-shared/src/contracts/mac-store-billing';

function resultFor(request: MacStoreBillingRequest, value: unknown): MacStoreBillingResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid App Store response');
  const input = value as Record<string, unknown>, keys = Object.keys(input).sort().join(',');
  if (request.action === 'catalog' && keys === 'price,trialAvailable' && typeof input.price === 'string' && input.price.trim() && input.price.length <= 256 && typeof input.trialAvailable === 'boolean')
    return { price: input.price, trialAvailable: input.trialAvailable };
  if (request.action === 'finish' && keys === 'finished' && input.finished === true) return { finished: true };
  if (request.action === 'purchase' && keys === 'cancelled' && input.cancelled === true) return { cancelled: true };
  if (request.action === 'purchase' && keys === 'pending' && input.pending === true) return { pending: true };
  if (['purchase', 'current', 'restore'].includes(request.action) && keys === 'transactions' && Array.isArray(input.transactions) && input.transactions.length <= 8) {
    const seen = new Set<string>();
    const transactions = input.transactions.map(row => {
      if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).sort().join(',') !== 'purchaseId,transactionId' ||
          typeof row.transactionId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(row.transactionId) ||
          typeof row.purchaseId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(row.purchaseId) || seen.has(row.transactionId)) throw new Error('Invalid App Store response');
      seen.add(row.transactionId);
      return { transactionId: row.transactionId, purchaseId: row.purchaseId };
    });
    return { transactions };
  }
  throw new Error('Invalid App Store response');
}

/** The native StoreKit module stays in the MAS main process and its app identity. */
export function mountCustomerMacStoreBilling(options: { window: () => BrowserWindow | null; assertOwner: () => Promise<unknown> }) {
  let closed = false, pending = false;
  const allowed = async (event: IpcMainInvokeEvent) => {
    const window = options.window();
    if (closed || !window || window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
        new URL(event.senderFrame.url).origin !== CUSTOMER_HOST_CONSOLE_ORIGIN) throw new Error('Use the signed-in Aglit app to manage subscriptions');
    await options.assertOwner();
  };
  ipcMain.handle('customer-mac-store-billing-v1', async (event, value: unknown): Promise<MacStoreBillingResult> => {
    const request = parseMacStoreBillingRequest(value);
    await allowed(event);
    if (process.platform !== 'darwin' || process.mas !== true) throw new Error('Install Aglit from the Mac App Store to manage this subscription');
    if (!releasePolicy.purchasesEnabled && (request.action === 'catalog' || request.action === 'purchase')) throw new Error('New subscription purchases are currently disabled.');
    if (pending) throw new Error('An App Store request is already in progress');
    pending = true;
    try {
      const root = path.join(process.resourcesPath, 'store-billing-mac');
      for (const name of ['aglit-storekit.node', 'libAglitStoreKit.dylib']) {
        const file = path.join(root, name), stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size < 1 || stat.size > 4 * 1024 * 1024 || fs.realpathSync(file) !== file)
          throw new Error('The installed App Store billing component is unavailable');
      }
      const native = require(path.join(root, 'aglit-storekit.node')) as { request(input: string): Promise<string> };
      const raw = await native.request(JSON.stringify(request));
      if (typeof raw !== 'string' || Buffer.byteLength(raw) > 16384) throw new Error('Invalid App Store response');
      const reply = JSON.parse(raw) as Record<string, unknown>;
      if (!reply || typeof reply !== 'object' || Array.isArray(reply) || reply.ok !== true || Object.keys(reply).sort().join(',') !== 'ok,result')
        throw new Error('App Store verification is unavailable. Check your App Store sign-in and try again.');
      const result = resultFor(request, reply.result);
      await allowed(event);
      return result;
    } finally { pending = false; }
  });
  return { dispose() { closed = true; ipcMain.removeHandler('customer-mac-store-billing-v1'); } };
}
