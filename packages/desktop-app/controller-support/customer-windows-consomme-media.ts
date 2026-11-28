import type { WebContents } from 'electron';
import { CUSTOMER_HOST_CONSOLE_ORIGIN } from '../../host-setup-shared/src/contracts/customer-host-console';
import { parseCustomerHostVmControlOwner } from '../../host-setup-shared/src/contracts/customer-host-vm-control';
import type { CustomerHostProductConnection } from './customer-host-product-connection';

/** Native viewer composition only. Consomme cannot carry mDNS discovery. Use
 * Chromium's supported default-interface policy for this enrolled viewer, not
 * an application-wide feature switch or a microphone/camera permission grant. */
export function customerWindowsConsommeMedia(deps: {
  contents: WebContents;
  setupOrigin: string;
  active(): boolean;
  assertOwner(): Promise<void>;
  connection(): CustomerHostProductConnection | null;
  transport(): Promise<Readonly<{ kind: 'openvmm-consomme-v1'; owner: unknown }> | null>;
}) {
  const contents = deps.contents, initial = contents.getWebRTCIPHandlingPolicy();
  const policy = 'default_public_and_private_interfaces';
  let serial = 0, selected = false, disposed = false;
  let admittedMainOrigin: string | null = null;
  let bound: CustomerHostProductConnection | null = null, unsubscribe: (() => void) | undefined;
  const origin = (value: string): string | null => {
    try { const url = new URL(value); return !url.username && !url.password && ['http:', 'https:'].includes(url.protocol) ? url.origin : null; }
    catch { return null; }
  };
  const mediaOrigin = (url: string, connection: CustomerHostProductConnection | null) => {
    const target = origin(url);
    return target !== null && (target === CUSTOMER_HOST_CONSOLE_ORIGIN || Boolean(connection && target === origin(connection.url)));
  };
  const trustedDocument = (url: string, connection: CustomerHostProductConnection) =>
    mediaOrigin(url, connection) || origin(url) === deps.setupOrigin;
  const reset = () => {
    ++serial;
    const restore = selected; selected = false; bound = null; admittedMainOrigin = null;
    const cancel = unsubscribe; unsubscribe = undefined;
    try { cancel?.(); } catch { /* Policy restoration still runs. */ }
    if (restore && !contents.isDestroyed() && contents.getWebRTCIPHandlingPolicy() === policy)
      contents.setWebRTCIPHandlingPolicy('default');
  };
  const prepare = async (target: string) => {
    const sequence = ++serial;
    try {
      const connection = deps.connection();
      // A pre-existing restrictive policy is never silently replaced.
      if (disposed || process.platform !== 'win32' || initial !== 'default' || !deps.active() || contents.isDestroyed() ||
          !connection || connection.isLive?.() !== true || !connection.nativeIdentity || !connection.onInvalidated ||
          !mediaOrigin(target, connection)) { reset(); return; }
      await deps.assertOwner();
      const transport = await deps.transport();
      if (sequence !== serial) return;
      if (!transport || transport.kind !== 'openvmm-consomme-v1') { reset(); return; }
      const owner = parseCustomerHostVmControlOwner(transport.owner);
      if (!owner.hostBinding.startsWith('customer-windows:') || connection.nativeIdentity.vmId !== owner.vmId ||
          connection.nativeIdentity.hostBinding !== owner.hostBinding) { reset(); return; }
      await deps.assertOwner();
      if (sequence !== serial) return;
      if (!deps.active() || deps.connection() !== connection || connection.isLive?.() !== true || contents.isDestroyed()) { reset(); return; }
      const main = contents.mainFrame, current = main.url || contents.getURL();
      if (!trustedDocument(current, connection) && current !== 'about:blank' && current !== '') { reset(); return; }
      // Never extend this policy to an embedded document from another origin.
      // Existing navigation/access rules are preserved; such a frame simply
      // restores the original policy before its navigation proceeds.
      if (main.framesInSubtree.some(frame => frame !== main && origin(frame.url) !== origin(current))) { reset(); return; }
      const currentPolicy = contents.getWebRTCIPHandlingPolicy();
      if (currentPolicy !== initial && !(selected && currentPolicy === policy)) { reset(); return; }
      unsubscribe?.();
      bound = connection;
      unsubscribe = connection.onInvalidated(() => { if (bound === connection) reset(); });
      if (sequence !== serial || bound !== connection || connection.isLive?.() !== true) {
        const cancel = unsubscribe; unsubscribe = undefined; cancel?.(); return;
      }
      admittedMainOrigin = origin(target);
      contents.setWebRTCIPHandlingPolicy(policy); selected = true;
    } catch { if (sequence === serial) reset(); }
  };
  const navigation = (details: { url: string; isMainFrame: boolean }) => {
    try {
      const connection = deps.connection();
      if (!deps.active() || selected && connection !== bound || connection?.isLive?.() !== true ||
          !mediaOrigin(details.url, connection) || !details.isMainFrame && origin(details.url) !== origin(contents.getURL())) reset();
      else if (details.isMainFrame && selected) admittedMainOrigin = origin(details.url);
    } catch { reset(); }
  };
  const frameCreated = (_event: Electron.Event, details: Electron.FrameCreatedDetails) => {
    try {
      const frame = details.frame;
      if (!frame) { reset(); return; }
      const url = frame.url, target = origin(url);
      // A cross-process main-frame creation belongs to the already admitted
      // navigation. Keep its policy before module scripts can create a peer.
      // New child/foreign frames still restore privacy before their code runs.
      if (frame.parent !== null || !selected || !admittedMainOrigin || !deps.active() ||
          deps.connection() !== bound || bound?.isLive?.() !== true ||
          target !== admittedMainOrigin && url !== '' && url !== 'about:blank') reset();
    } catch { reset(); }
  };
  const committed = (_event: Electron.Event, url: string, _code: number, _status: string, isMainFrame: boolean) => {
    try { if (!isMainFrame || !mediaOrigin(url, deps.connection())) reset(); } catch { reset(); }
  };
  const loaded = () => { if (!contents.isDestroyed()) void prepare(contents.getURL()); };
  const dispose = () => {
    if (disposed) return;
    disposed = true; reset();
    contents.removeListener('did-start-navigation', navigation);
    contents.removeListener('will-frame-navigate', navigation);
    contents.removeListener('will-redirect', navigation);
    contents.removeListener('frame-created', frameCreated);
    contents.removeListener('did-frame-navigate', committed);
    contents.removeListener('dom-ready', loaded);
    contents.removeListener('destroyed', dispose);
  };
  contents.on('did-start-navigation', navigation);
  contents.on('will-frame-navigate', navigation);
  contents.on('will-redirect', navigation);
  contents.on('frame-created', frameCreated);
  contents.on('did-frame-navigate', committed);
  contents.on('dom-ready', loaded);
  contents.once('destroyed', dispose);
  return Object.freeze({ prepare, reset, dispose });
}
