import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { preparePublicDesktopActivationNative, discardPublicDesktopPreparationNative, nativePreparationChildrenClosed } from '../api/src/services/core/public-desktop-activation-native';
import { qualifyInitialWindowsDesktopBaselineNative, readmitPublicWindowsDesktopWorkerNative } from '../api/src/services/core/public-desktop-baseline-native';

// Fixed packaged bytes only. Callers select neither JavaScript nor native tools.
const data = workerData?.request;
if (isMainThread || !parentPort || !data || typeof data !== 'object' || Array.isArray(data) ||
    (data.mode === 'update'
      ? Object.keys(data).sort().join(',') !== 'cancelled,mode,profileRoot,repository,update'
      : data.mode === 'discard-preparation'
      ? Object.keys(data).sort().join(',') !== 'cancelled,consumed,mode,profileRoot,repository,stage' || typeof data.consumed !== 'boolean'
      : !['initial-windows-baseline','readmit-windows-worker'].includes(data.mode) || Object.keys(data).sort().join(',') !== 'cancelled,expected,mode,profileRoot,repository') ||
    typeof data.profileRoot !== 'string' || typeof data.repository !== 'string' ||
    !(data.cancelled instanceof SharedArrayBuffer) || data.cancelled.byteLength !== 4) {
  throw Error('Native Desktop preparation worker required');
}
const port = parentPort;
const controller = new AbortController();
const cancel = () => controller.abort();
port.on('message', message => { if (message === 'cancel') cancel(); });
port.on('close', cancel);
void (async () => {
  let terminal: unknown;
  let prepared: Awaited<ReturnType<typeof preparePublicDesktopActivationNative>>|undefined;
  try {
    const cancelled = new Int32Array(data.cancelled);
    const result = data.mode === 'update'
      ? prepared=await preparePublicDesktopActivationNative(data.update, data.profileRoot, data.repository, controller.signal, cancelled)
      : data.mode === 'discard-preparation'
      ? (discardPublicDesktopPreparationNative(data.stage,data.profileRoot,data.consumed),{discarded:true})
      : data.mode==='readmit-windows-worker'
      ? await readmitPublicWindowsDesktopWorkerNative(data.profileRoot,data.repository,data.expected,controller.signal,cancelled)
      : await qualifyInitialWindowsDesktopBaselineNative(data.profileRoot, data.repository, data.expected, controller.signal, cancelled);
    controller.signal.throwIfAborted();
    terminal = result;
  } catch (error) {
    // Native output remains private; a fixed failure cannot leak child arguments
    // or turn an incomplete occurrence into successful admission.
    if (data.mode === 'initial-windows-baseline' &&
        (error as { code?: unknown })?.code === 'initial_public_baseline_mismatch') {
      terminal = { failure: 'initial_public_baseline_mismatch' };
    }
    process.exitCode = 1;
  } finally {
    if(prepared&&terminal!==prepared&&nativePreparationChildrenClosed()){
      try{discardPublicDesktopPreparationNative(prepared.stageCustody,data.profileRoot,false);}catch{console.warn('[AutoUpdater] Unpublished returned preparation cleanup deferred.');}
    }
    if (nativePreparationChildrenClosed()) {
      try{port.postMessage({ nativeChildrenClosed: true, result: terminal ?? { failure: 'native_preparation_failed' } });}
      catch{if(prepared){try{discardPublicDesktopPreparationNative(prepared.stageCustody,data.profileRoot,false);}catch{console.warn('[AutoUpdater] Unpublished preparation delivery cleanup deferred.');}}}
    }
    port.removeAllListeners();
    port.close();
  }
})();
