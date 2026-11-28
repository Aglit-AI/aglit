import { contextBridge, ipcRenderer } from 'electron';

window.addEventListener('DOMContentLoaded',()=>{
  document.documentElement.classList.add('aglit-native-host-window',`aglit-native-host-${process.platform}`);
},{once:true});
import { isVendorConsoleUrl, MAX_VENDOR_CONSOLE_PIXELS, parseVendorConsoleInput, vendorConsoleChannels } from '../../host-app/electron/customer-mac-vendor-console-contract';

if (isVendorConsoleUrl(window.location.href)) {
  // No setup/account/SDK bridge is mounted in the console document.
  contextBridge.exposeInMainWorld('aglitVendorConsole', Object.freeze({
    input: (value: unknown) => ipcRenderer.invoke(vendorConsoleChannels.input, parseVendorConsoleInput(value)),
    onFrame: (listener: (frame: { width: number; height: number; sequence: number; rgba: Uint8Array }) => void) => {
      if (typeof listener !== 'function') throw new Error('Console listener required');
      const receive = (_event: unknown, value: { width: number; height: number; sequence: number; rgba: Uint8Array }) => {
        if (!value || !Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height) ||
          value.width < 1 || value.height < 1 || value.width > 4096 || value.height > 4096 || value.width * value.height > MAX_VENDOR_CONSOLE_PIXELS ||
          !Number.isSafeInteger(value.sequence) || value.sequence < 1 || !(value.rgba instanceof Uint8Array) || value.rgba.byteLength !== value.width * value.height * 4) return;
        listener(value);
      };
      ipcRenderer.on(vendorConsoleChannels.frame, receive);
      return () => ipcRenderer.removeListener(vendorConsoleChannels.frame, receive);
    },
    onStatus: (listener: (status: string) => void) => {
      if (typeof listener !== 'function') throw new Error('Console listener required');
      const receive = (_event: unknown, value: unknown) => {
        if (value === 'connected' || value === 'unavailable' || value === 'closed') listener(value);
      };
      ipcRenderer.on(vendorConsoleChannels.status, receive);
      return () => ipcRenderer.removeListener(vendorConsoleChannels.status, receive);
    },
  }));
} else {
  require('../../host-app/electron/customer-controller-preload');
}
