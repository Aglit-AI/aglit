import * as Crypto from 'expo-crypto';
import { AppRegistry, AppState, NativeEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';

type NativeExecution = {
  begin(id: string, title: string): Promise<string>;
  getState?(id: string): Promise<unknown>;
  progress(id: string): void;
  end(id: string, success: boolean): Promise<void>;
  addListener(name: string): void;
  removeListeners(count: number): void;
};
type IOSExecutionState = { version: 1; epoch: string; revision: number; id: string; mode: 'foreground' | 'limited' | 'continued' | 'ended'; active: boolean };
/** A query fixes the native epoch; queued events can advance, never rewind, it. */
class IOSExecutionGrant {
  private state?: IOSExecutionState;
  private buffered: IOSExecutionState[] = [];
  constructor(private readonly id: string, private readonly changed: () => void) {}
  get active() { return this.state?.active === true; }
  get mode() { return this.state?.mode ?? 'foreground'; }
  private parse(raw: unknown): IOSExecutionState | undefined {
    if (!raw || typeof raw !== 'object') return;
    const v = raw as IOSExecutionState;
    if (v.version !== 1 || v.id !== this.id || typeof v.epoch !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(v.epoch) ||
        !Number.isSafeInteger(v.revision) || v.revision < 0 || typeof v.active !== 'boolean' ||
        !['foreground', 'limited', 'continued', 'ended'].includes(v.mode) || v.active === (v.mode === 'ended')) return;
    return { version: 1, epoch: v.epoch, revision: v.revision, id: v.id, mode: v.mode, active: v.active };
  }
  observe(raw: unknown) {
    const state = this.parse(raw); if (!state) return;
    if (!this.state) { this.buffered.push(state); if (this.buffered.length > 16) this.buffered.shift(); return; }
    this.advance(state);
  }
  reconcile(raw: unknown): boolean {
    const state = this.parse(raw); if (!state || this.state && state.epoch !== this.state.epoch) return false;
    if (!this.state) { this.state = state; this.changed(); }
    else this.advance(state);
    for (const event of this.buffered) this.advance(event);
    this.buffered = [];
    return true;
  }
  private advance(state: IOSExecutionState) {
    if (!this.state || state.epoch !== this.state.epoch || state.revision <= this.state.revision) return;
    this.state = state; this.changed();
  }
}

export type MobileComputerExecution = { signal: AbortSignal; progress(): void; canContinueInBackground?(): boolean; nativeLeaseId?: string };

// Process-local capability associated only by the native runtime. Neither page
// content nor serialized tool inputs can claim a foreground-service grant.
const browserExecutions = new WeakMap<AbortSignal, MobileComputerExecution>();
const executionLifetimes = new Map<string, { promise: Promise<void>; finish(): void }>();
let notificationPermissionRequest: Promise<void> | undefined;
function requestComputerWorkNotifications(): Promise<void> {
  if (notificationPermissionRequest) return notificationPermissionRequest;
  notificationPermissionRequest = (async () => {
    if (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) return;
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS, {
      title: 'Keep computer work running',
      message: 'Allow notifications so Aglit can show ongoing computer work and a Stop button when you leave the app.',
      buttonPositive: 'Continue',
      buttonNegative: 'Not now',
    });
  })().catch(() => { /* Native admission checks the actual permission again. */ })
    .finally(() => {
      // Coalesce only an in-flight system dialog. A later explicit task must
      // recheck permission after denial or a change in Android settings.
      notificationPermissionRequest = undefined;
    });
  return notificationPermissionRequest;
}
if (Platform.OS === 'android') {
  // Keep the existing RN timer scheduler active for this foreground-service
  // lease. This task never starts another operation or another React runtime.
  AppRegistry.registerHeadlessTask('AglitMobileComputerExecution', () => async data => {
    await executionLifetimes.get(data.id)?.promise;
  });
}
export function bindMobileBrowserExecution(signal: AbortSignal, execution?: MobileComputerExecution) {
  if (execution) browserExecutions.set(signal, execution);
}
export function canContinueMobileBrowserWork(signal?: AbortSignal): boolean {
  return (Platform.OS === 'android' || Platform.OS === 'ios' && typeof NativeModules.MobileVitreModule?.exchangeForTabWithLease === 'function') && !!signal && !signal.aborted &&
    browserExecutions.get(signal)?.canContinueInBackground?.() === true;
}
export function mobileBrowserExecutionLease(signal?: AbortSignal): string | undefined {
  if (!signal || signal.aborted) return;
  if (Platform.OS === 'ios' && AppState.currentState === 'active' && typeof NativeModules.MobileVitreModule?.exchangeForTabWithLease === 'function') {
    return browserExecutions.get(signal)?.nativeLeaseId;
  }
  return canContinueMobileBrowserWork(signal) ? browserExecutions.get(signal)?.nativeLeaseId : undefined;
}

export class MobileComputerInterruptedError extends Error {
  constructor(message: string) { super(message); this.name = 'MobileComputerInterruptedError'; }
}

const returnToApp = () => new MobileComputerInterruptedError(
  'Computer work was interrupted because background execution is unavailable. Return to Aglit, review the last tool result and ask to continue. Saved files and messages are preserved; submitted actions are not automatically repeated.'
);

/** One ephemeral native lease for explicit work, never a scheduler or replay queue. */
export async function withMobileComputerExecution<T>(
  title: string, signal: AbortSignal | undefined,
  operation: (execution: MobileComputerExecution) => Promise<T>,
): Promise<T> {
  if (AppState.currentState !== 'active') throw returnToApp();
  if (signal?.aborted) throw signal.reason ?? new Error('Stopped');
  const native = NativeModules.MobileComputerExecutionModule as NativeExecution | undefined;
  if (native && Platform.OS === 'android' && Number(Platform.Version) >= 33) {
    // The system permission dialog may temporarily deactivate the activity.
    // Ask before installing the work lifetime observer; no work has started yet.
    await requestComputerWorkNotifications();
    if (signal?.aborted) throw signal.reason ?? new Error('Stopped');
    if (AppState.currentState !== 'active') throw returnToApp();
  }
  const id = Crypto.randomUUID(), controller = new AbortController();
  if (Platform.OS === 'android') {
    let finish!: () => void;
    const promise = new Promise<void>(resolve => { finish = resolve; });
    executionLifetimes.set(id, { promise, finish });
  }
  let mode = 'foreground', closed = false, success = false, iosAdmitted = false;
  let iosGrant: IOSExecutionGrant | undefined;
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
    if (state !== 'active' && (Platform.OS === 'ios' ? mode !== 'continued' : mode === 'foreground')) stop(returnToApp());
  });
  let nativeListener: { remove(): void } | undefined;
  let stateSubscription: { remove(): void } | undefined;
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
        const emitter = new NativeEventEmitter(native as never);
        nativeListener = emitter.addListener('MobileComputerExecutionExpired', event => {
          if (event?.id !== id || typeof event.reason !== 'string') return;
          stop(new MobileComputerInterruptedError(event.reason === 'notification-stop'
            ? 'Computer work was stopped from its notification. Saved files and messages are preserved.'
            : event.reason === 'protected_data_unavailable'
              ? 'Computer work stopped because the locked phone made protected data unavailable. Unlock your phone, return to Aglit, review the last tool result and ask to continue. Saved files and messages are preserved; submitted actions are not automatically repeated.'
              : 'The system ended background computer execution. Return to Aglit, review the last tool result and ask to continue. Saved files and messages are preserved; submitted actions are not automatically repeated.'));
        });
        const queryIOSState = async () => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const state = await Promise.race([native.getState!(id), new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('Native execution state timed out')), 5000);
            })]);
            if (closed || !iosGrant?.reconcile(state)) throw new Error('Native execution state changed');
          } finally { clearTimeout(timer); }
        };
        if (Platform.OS === 'ios' && typeof native.getState === 'function') {
          iosGrant = new IOSExecutionGrant(id, () => {
            if (closed) return;
            mode = iosAdmitted && iosGrant?.active ? iosGrant.mode : 'foreground';
            if (iosAdmitted && !iosGrant?.active) stop(returnToApp());
            if (AppState.currentState !== 'active' && mode !== 'continued') stop(returnToApp());
          });
          stateSubscription = emitter.addListener('MobileComputerExecutionState', state => iosGrant?.observe(state));
          await queryIOSState();
        }
        if (controller.signal.aborted) throw interruption ?? new Error('Stopped');
        let admissionOpen = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const admission = native.begin(id, title.slice(0, 120));
          void admission.then(() => { if (!admissionOpen || closed) void end(); }, () => {});
          const granted = await Promise.race([
            admission,
            new Promise<string>((_, reject) => { timer = setTimeout(() => reject(new Error('Native execution admission timed out')), 15000); }),
          ]);
          if (Platform.OS === 'ios') {
            // A begin reply may only be limited; the versioned native state is authoritative.
            if (iosGrant) { iosAdmitted = true; await queryIOSState(); mode = iosGrant.active ? iosGrant.mode : 'foreground'; }
            else mode = 'foreground';
          } else if (['foreground-service', 'continued', 'limited'].includes(granted)) mode = granted;
        } finally { admissionOpen = false; clearTimeout(timer); }
      } catch (error) {
        const code = (error as { code?: string })?.code;
        const reason = ['EXECUTION_FOREGROUND_REQUIRED', 'EXECUTION_NOTIFICATIONS_REQUIRED',
          'EXECUTION_INVALID_ARGUMENT', 'EXECUTION_ALREADY_ACTIVE', 'EXECUTION_UNAVAILABLE'].includes(code ?? '')
          ? code : 'EXECUTION_ADMISSION_FAILED';
        console.info('[MobileComputerExecution] native admission unavailable', { platform: Platform.OS, reason });
        if ((error as { code?: string })?.code === 'EXECUTION_FOREGROUND_REQUIRED') {
          stop(returnToApp());
        }
        // Notification denial, an absent implementation, or native admission
        // failure keeps foreground operation usable without claiming a grant.
        mode = 'foreground';
        if (Platform.OS === 'ios') iosAdmitted = false;
      }
    }
    console.info('[MobileComputerExecution] admission mode', { platform: Platform.OS, mode });
    if (AppState.currentState !== 'active' && (Platform.OS === 'ios' ? mode !== 'continued' : mode === 'foreground')) stop(returnToApp());
    if (signal?.aborted) forwardAbort();
    if (controller.signal.aborted) throw interruption ?? signal?.reason ?? new Error('Stopped');
    const pending = operation({
      signal: controller.signal,
      get nativeLeaseId() { if (closed || controller.signal.aborted) return; return Platform.OS === 'ios' ? iosAdmitted && iosGrant?.active ? id : undefined : mode === 'foreground-service' ? id : undefined; },
      canContinueInBackground: () => !closed && !controller.signal.aborted && (Platform.OS === 'ios'
        ? iosAdmitted && iosGrant?.active === true && iosGrant.mode === 'continued'
        : Platform.OS === 'android' && mode === 'foreground-service'),
      progress() {
        if (!closed && !controller.signal.aborted && mode !== 'foreground') {
          const receiptAt = globalThis.performance?.now?.() ?? Date.now();
          if (receiptAt >= lastProgressAt && receiptAt - lastProgressAt < 1000) return;
          lastProgressAt = receiptAt;
          try { native?.progress(id); } catch { /* Progress is advisory; native expiry remains authoritative. */ }
        }
      },
    });
    let result: T;
    if (Platform.OS === 'ios') {
      let abort!: () => void;
      const interrupted = new Promise<never>((_, reject) => {
        abort = () => reject(interruption ?? signal?.reason ?? new Error('Stopped'));
        controller.signal.addEventListener('abort', abort, { once: true });
        if (controller.signal.aborted) abort();
      });
      try { result = await Promise.race([pending, interrupted]); }
      finally { controller.signal.removeEventListener('abort', abort); }
    } else result = await pending;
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
    try { await end(); } finally {
      executionLifetimes.get(id)?.finish(); executionLifetimes.delete(id);
      stateSubscription?.remove(); nativeListener?.remove();
    }
  }
}
