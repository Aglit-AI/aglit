import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { preparePublicDesktopActivationNative, nativePreparationChildrenClosed } from '../api/src/services/core/public-desktop-activation-native';
import { qualifyInitialWindowsDesktopBaselineNative } from '../api/src/services/core/public-desktop-baseline-native';

// Fixed packaged bytes only. Callers select neither JavaScript nor native tools.
const data = workerData?.request;
if (isMainThread || !parentPort || !data || typeof data !== 'object' || Array.isArray(data) ||
    (data.mode === 'update'
      ? Object.keys(data).sort().join(',') !== 'cancelled,mode,profileRoot,repository,update'
      : data.mode !== 'initial-windows-baseline' || Object.keys(data).sort().join(',') !== 'cancelled,expected,mode,profileRoot,repository') ||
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
  try {
    const cancelled = new Int32Array(data.cancelled);
    const result = data.mode === 'update'
      ? await preparePublicDesktopActivationNative(data.update, data.profileRoot, data.repository, controller.signal, cancelled)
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
    if (nativePreparationChildrenClosed()) port.postMessage({ nativeChildrenClosed: true, result: terminal ?? { failure: 'native_preparation_failed' } });
    port.removeAllListeners();
    port.close();
  }
})();
