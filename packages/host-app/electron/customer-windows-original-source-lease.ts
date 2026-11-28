import { app, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import type { CustomerHostProductConnection } from './customer-host-product-connection';
import { customerHostConfiguredProfile, customerWindowsStoreMode, isNativeCustomerWindowsPackageResources, isPrivateCustomerProfile } from '../../desktop-app/electron/customer-host-package';
import { parseCustomerHostVmControlOwner } from '../../host-setup-shared/src/contracts/customer-host-vm-control';

/** Main-only custody gate for the original LOCAL-TEST Store process. This lease
 * admits no source path, executable, origin, renderer IPC or guest operation.
 * Callers must separately admit source bytes and retain existing sender/route
 * policies. A source launcher never opens or borrows the customer profile. */
export async function admitCustomerWindowsOriginalSourceLease(deps: {
  profile: string;
  window: BrowserWindow;
  assertOwner(): Promise<void>;
  active(): boolean;
  currentConnection(): CustomerHostProductConnection | null;
  owner(): Promise<unknown>;
}) {
  const window = deps.window, contents = window.webContents;
  const windowId = window.id, contentsId = contents.id;
  const connection = deps.currentConnection();
  let revoked = false;
  let unsubscribe: (() => void) | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const revocations = new Set<() => void>();
  const close = () => {
    const alreadyRevoked = revoked;
    revoked = true;
    if (expiryTimer) clearTimeout(expiryTimer);
    unsubscribe?.(); unsubscribe = undefined;
    window.removeListener('closed', close);
    contents.removeListener('destroyed', close);
    if (!alreadyRevoked) for (const listener of revocations) { try { listener(); } catch { /* Revocation remains final. */ } }
    revocations.clear();
  };
  const assertContext = () => {
    if (revoked || process.platform !== 'win32' || process.arch !== 'x64' || !app.isPackaged ||
        customerWindowsStoreMode() !== 'local-test' || !isNativeCustomerWindowsPackageResources(process.resourcesPath) ||
        customerHostConfiguredProfile() !== deps.profile || app.getPath('userData') !== deps.profile ||
        !isPrivateCustomerProfile(deps.profile) || !deps.active() || window.isDestroyed() ||
        window.id !== windowId || contents.isDestroyed() || contents.id !== contentsId ||
        window.webContents !== contents || !connection || deps.currentConnection() !== connection ||
        connection.isLive?.() !== true) throw Error('Original local-test source custody required');
  };
  try {
    assertContext();
    await deps.assertOwner(); assertContext();
    const original = parseCustomerHostVmControlOwner(await deps.owner());
    if (!original.hostBinding.startsWith('customer-windows:')) throw Error('Original Windows source owner required');
    const ownerBytes = JSON.stringify(original);
    await deps.assertOwner(); assertContext();
    const expiresAt = Date.now() + 10 * 60 * 1000;
    let checking: Promise<void> | undefined;
    // Share only the currently running native observation, never a settled
    // authority result or time-based permission cache.
    const assertLive = () => checking ??= Promise.resolve().then(async () => {
      try {
        assertContext();
        if (Date.now() >= expiresAt) throw Error('Source custody expired');
        // Both observations are fresh. Run them together so their shared native
        // principal query coalesces only while in flight; no settled result is reused.
        const [, currentOwner] = await Promise.all([deps.assertOwner(), deps.owner()]);
        assertContext();
        const current = parseCustomerHostVmControlOwner(currentOwner);
        if (Date.now() >= expiresAt || JSON.stringify(current) !== ownerBytes)
          throw Error('Original source owner changed');
      } catch { close(); throw Error('Original local-test source lease unavailable'); }
    }).finally(() => { checking = undefined; });
    window.once('closed', close);
    contents.once('destroyed', close);
    unsubscribe = connection!.onInvalidated?.(close);
    await assertLive();
    expiryTimer = setTimeout(close, Math.max(1, expiresAt - Date.now()));
    expiryTimer.unref();
    return Object.freeze({ kind: 'aglit-original-windows-source-lease-v1' as const,
      id: randomUUID(), expiresAt, assertLive, close,
      onRevoked(listener: () => void) {
        if (revoked) { listener(); return () => {}; }
        revocations.add(listener); return () => { revocations.delete(listener); };
      } });
  } catch { close(); throw Error('Original local-test source lease unavailable'); }
}
