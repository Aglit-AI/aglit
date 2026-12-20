import type { VmComputer, VmPlatform } from './model';

export type VmResult<Value = void> = { ok: true; value: Value } | {
  ok: false;
  code: 'not-available' | 'invalid-state' | 'insufficient-resources' | 'engine-failed';
  reason: string;
  resumeSetup?: boolean;
};

export type VmObservation = 'unallocated' | 'setup-stopped' | 'setup-running' | 'stopped' | 'running' | 'unresolved';

export type VmGuestAccountAction = 'status' | 'login' | 'enable-access' | 'browser-status';

export type VmSshConnection = { executable: string; args: string[] };

export interface VmModule {
  /** Native child lifetime, including boot and guest readiness failures. */
  hasActiveEngine?(): boolean;
  /** Current operation reported by this VM's owner. Never infer readiness from a progress label. */
  setupStage?(computer: VmComputer): string | undefined;
  initializeGuest?(computer: VmComputer): Promise<VmResult>;
  diskState?(computer: VmComputer): Promise<{ diskGB: number; pendingDiskGB?: number } | undefined>;
  /** Grow the enrolled disk and confirm both the target and the restarted runtime before returning success. */
  resizeDisk?(computer: VmComputer, diskGB: number, assertCurrent: () => Promise<void>): Promise<VmResult>;
  /** Account and Anywhere Access in the running guest, decided by the host's VM custody. */
  guestAccount?(computer: VmComputer, action: VmGuestAccountAction, fields: Record<string, string>): Promise<VmResult<Record<string, unknown>>>;
  view?(computer: VmComputer): Promise<VmResult>;
  ssh?(computer: VmComputer): Promise<VmResult<VmSshConnection>>;
  checkAvailability?(): Promise<VmResult>;
  /** Inspect verified native custody without mutating it. Report stopped/running only for an owned, bootstrapped VM. Setup observations require verified ownership and resumable setup. Report unallocated only if allocation and guest setup never took effect. */
  inspect(computer: VmComputer): Promise<VmResult<VmObservation>>;
  /** Allocate an owned VM, boot it and verify that its guest runtime is ready. */
  provision(computer: VmComputer): Promise<VmResult>;
  /** True when a previous Desktop died (killed, crashed, computer restarted) while this VM ran, so its engine went with it. */
  interruptedByHost?(computer: VmComputer): Promise<boolean>;
  /** Start an existing VM and reconnect to its installed guest runtime. */
  start(computer: VmComputer): Promise<VmResult>;
  /** Shut down and confirm exit before releasing capacity. Fails if ownership cannot be verified, shutdown times out or the engine remains active. */
  stop(computer: VmComputer): Promise<VmResult>;
  /** Delete a stopped VM's owned assets only. Fails if active, custody is uncertain or cleanup cannot be confirmed. */
  delete(computer: VmComputer): Promise<VmResult>;
}

export function unavailableVm(platform: VmPlatform): Extract<VmResult, { ok: false }> {
  const engine = platform === 'darwin' ? 'macOS Virtualization' : 'Windows OpenVMM';
  return {
    ok: false, code: 'not-available', reason: `${engine} VM engine is not available on this build.`,
  };
}

// The embedded API and the Electron main process can be bundled independently.
const native = globalThis as typeof globalThis & {
  __aglitDesktopVmEngine?: { profile:string; platform:VmPlatform; module:VmModule };
  __aglitDesktopVmAdmission?: { starting: number; retiring: boolean };
};
const admission = native.__aglitDesktopVmAdmission ??= { starting: 0, retiring: false };

export function desktopVmUpdateBlocked(): boolean {
  if (admission.starting) return true;
  const engine = native.__aglitDesktopVmEngine;
  if (!engine) return false;
  try { return engine.module.hasActiveEngine?.() !== false; }
  catch { return true; }
}

// Reserve the restart synchronously. A guest must never start between the
// last check and the asynchronous provider shutdown or application relaunch.
export function reserveDesktopUpdate(): (() => void) | null {
  if (admission.retiring || desktopVmUpdateBlocked()) return null;
  admission.retiring = true;
  return () => { admission.retiring = false; };
}

export function registerDesktopVmModule(profile:string,platform:VmPlatform,module:VmModule):void {
  if(platform!==process.platform||native.__aglitDesktopVmEngine)throw Error('Original Desktop VM engine owner required');
  // Keep the owner alive even between the two cold boots of a disk resize.
  const boot = async (operation: () => Promise<VmResult>): Promise<VmResult> => {
    if (admission.retiring) return { ok: false, code: 'invalid-state', reason: 'Desktop is restarting for an update. Retry after it opens.' };
    admission.starting++;
    try { return await operation(); }
    finally { admission.starting--; }
  };
  const guarded: VmModule = {
    ...module,
    start: computer => boot(() => module.start(computer)),
    provision: computer => boot(() => module.provision(computer)),
  };
  if (module.resizeDisk) guarded.resizeDisk = (...args) => boot(() => module.resizeDisk!(...args));
  Object.freeze(guarded);
  native.__aglitDesktopVmEngine=Object.freeze({profile,platform,module:guarded});
}

export function desktopVmModule(profile:string,platform:VmPlatform):VmModule|undefined {
  const installed=native.__aglitDesktopVmEngine;
  return installed?.profile===profile&&installed.platform===platform?installed.module:undefined;
}
