import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { preparePublicDesktopActivationNative } from '../api/src/services/core/public-desktop-activation-native';
import { qualifyInitialWindowsDesktopBaselineNative } from '../api/src/services/core/public-desktop-baseline-native';

// Fixed packaged entry only. Callers select neither JavaScript nor native tools.
if (isMainThread || !parentPort || !workerData || typeof workerData !== 'object' || Array.isArray(workerData) ||
    (workerData.mode === 'update'
      ? Object.keys(workerData).sort().join(',') !== 'cancelled,mode,profileRoot,repository,update'
      : workerData.mode !== 'initial-windows-baseline' || Object.keys(workerData).sort().join(',') !== 'cancelled,expected,mode,profileRoot,repository') ||
    typeof workerData.profileRoot !== 'string' || typeof workerData.repository !== 'string' ||
    !(workerData.cancelled instanceof SharedArrayBuffer) || workerData.cancelled.byteLength !== 4) {
  throw Error('Native Desktop preparation worker required');
}
const port = parentPort;
const controller = new AbortController();
const cancel = () => controller.abort();
port.on('message', message => { if (message === 'cancel') cancel(); });
port.on('close', cancel);
void (async () => {
  try {
    const cancelled = new Int32Array(workerData.cancelled);
    const result = workerData.mode === 'update'
      ? await preparePublicDesktopActivationNative(workerData.update, workerData.profileRoot, workerData.repository, controller.signal, cancelled)
      : await qualifyInitialWindowsDesktopBaselineNative(workerData.profileRoot, workerData.repository, workerData.expected, controller.signal, cancelled);
    controller.signal.throwIfAborted();
    port.postMessage(result);
  } catch (error) {
    // Native output remains private; a fixed failure cannot leak child arguments
    // or turn an incomplete occurrence into successful admission.
    if (workerData.mode === 'initial-windows-baseline' &&
        (error as { code?: unknown })?.code === 'initial_public_baseline_mismatch') {
      port.postMessage({ failure: 'initial_public_baseline_mismatch' });
    }
    process.exitCode = 1;
  } finally {
    port.removeAllListeners();
    port.close();
  }
})();
