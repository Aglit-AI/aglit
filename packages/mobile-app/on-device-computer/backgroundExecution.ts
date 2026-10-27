import * as Crypto from 'expo-crypto';
import { AppState, NativeEventEmitter, NativeModules } from 'react-native';

type NativeExecution = {
  begin(id: string, title: string): Promise<string>;
  progress(id: string): void;
  end(id: string, success: boolean): Promise<void>;
  addListener(name: string): void;
  removeListeners(count: number): void;
};
export type MobileComputerExecution = { signal: AbortSignal; progress(): void };

export class MobileComputerInterruptedError extends Error {
  constructor(message: string) { super(message); this.name = 'MobileComputerInterruptedError'; }
}

const returnToApp = () => new MobileComputerInterruptedError(
  'Computer work was interrupted because background execution is unavailable. Return to Aglit and start the task again. Saved files and messages are preserved.'
);

/** One ephemeral native lease for explicit work, never a scheduler or replay queue. */
export async function withMobileComputerExecution<T>(
  title: string, signal: AbortSignal | undefined,
  operation: (execution: MobileComputerExecution) => Promise<T>,
): Promise<T> {
  if (AppState.currentState !== 'active') throw returnToApp();
  if (signal?.aborted) throw signal.reason ?? new Error('Stopped');
  const native = NativeModules.MobileComputerExecutionModule as NativeExecution | undefined;
  const id = Crypto.randomUUID(), controller = new AbortController();
  let mode = 'foreground', closed = false, success = false;
  let lastProgressAt = -Infinity;
  let interruption: Error | undefined;
  const stop = (error?: Error) => {
    if (controller.signal.aborted) return;
    interruption = error;
    controller.abort(error ?? signal?.reason);
  };
  const forwardAbort = () => stop();
  signal?.addEventListener('abort', forwardAbort, { once: true });
  const stateListener = AppState.addEventListener('change', state => {
    if (state !== 'active' && mode === 'foreground') stop(returnToApp());
  });
  let nativeListener: { remove(): void } | undefined;
  const end = async () => {
    if (!native) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        native.end(id, success),
        new Promise<void>(resolve => { timer = setTimeout(resolve, 5000); }),
      ]);
    } catch { /* A dead native bridge cannot retain a JS listener or replay work. */ }
    finally { clearTimeout(timer); }
  };
  try {
    if (native) {
      try {
        // Subscribe before begin: expiry can race with the native promise reply.
        nativeListener = new NativeEventEmitter(native as never).addListener('MobileComputerExecutionExpired', event => {
          if (event?.id !== id || typeof event.reason !== 'string') return;
          stop(new MobileComputerInterruptedError(event.reason === 'notification-stop'
            ? 'Computer work was stopped from its notification. Saved files and messages are preserved.'
            : 'The system ended background computer execution. Return to Aglit and start the task again. Saved files and messages are preserved.'));
        });
        let admissionOpen = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const admission = native.begin(id, title.slice(0, 120));
          void admission.then(() => { if (!admissionOpen || closed) void end(); }, () => {});
          const granted = await Promise.race([
            admission,
            new Promise<string>((_, reject) => { timer = setTimeout(() => reject(new Error('Native execution admission timed out')), 15000); }),
          ]);
          if (['foreground-service', 'continued', 'limited'].includes(granted)) mode = granted;
        } finally { admissionOpen = false; clearTimeout(timer); }
      } catch (error) {
        if ((error as { code?: string })?.code === 'EXECUTION_FOREGROUND_REQUIRED') {
          stop(returnToApp());
        }
        // Notification denial, an absent implementation, or native admission
        // failure keeps foreground operation usable without claiming a grant.
        mode = 'foreground';
      }
    }
    if (AppState.currentState !== 'active' && mode === 'foreground') stop(returnToApp());
    if (signal?.aborted) forwardAbort();
    if (controller.signal.aborted) throw interruption ?? signal?.reason ?? new Error('Stopped');
    const result = await operation({
      signal: controller.signal,
      progress() {
        if (!closed && !controller.signal.aborted && mode !== 'foreground') {
          const receiptAt = globalThis.performance?.now?.() ?? Date.now();
          if (receiptAt >= lastProgressAt && receiptAt - lastProgressAt < 1000) return;
          lastProgressAt = receiptAt;
          try { native?.progress(id); } catch { /* Progress is advisory; native expiry remains authoritative. */ }
        }
      },
    });
    if (controller.signal.aborted) throw interruption ?? signal?.reason ?? new Error('Stopped');
    success = true;
    return result;
  } catch (error) { throw interruption ?? error; }
  finally {
    closed = true;
    signal?.removeEventListener('abort', forwardAbort);
    stateListener.remove();
    // Keep the last native observer alive until the owned grant receives its
    // success result; iOS tears down the controller when observation ends.
    try { await end(); } finally { nativeListener?.remove(); }
  }
}
