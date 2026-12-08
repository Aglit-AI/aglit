import type { VmComputer, VmPlatform } from './model';

export type VmResult<Value = void> = { ok: true; value: Value } | {
  ok: false;
  code: 'not-available' | 'invalid-state' | 'insufficient-resources' | 'engine-failed';
  reason: string;
};

export type VmObservation = 'unallocated' | 'setup-stopped' | 'setup-running' | 'stopped' | 'running' | 'unresolved';

export type VmGuestAccountAction = 'status' | 'login' | 'enable-access' | 'browser-status';

export type VmSshConnection = { executable: string; args: string[] };

export interface VmModule {
  initializeGuest?(computer: VmComputer): Promise<VmResult>;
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
const native = globalThis as typeof globalThis & { __aglitDesktopVmEngine?: { profile:string; platform:VmPlatform; module:VmModule } };

export function registerDesktopVmModule(profile:string,platform:VmPlatform,module:VmModule):void {
  if(platform!==process.platform||native.__aglitDesktopVmEngine)throw Error('Original Desktop VM engine owner required');
  native.__aglitDesktopVmEngine=Object.freeze({profile,platform,module:Object.freeze(module)});
}

export function desktopVmModule(profile:string,platform:VmPlatform):VmModule|undefined {
  const installed=native.__aglitDesktopVmEngine;
  return installed?.profile===profile&&installed.platform===platform?installed.module:undefined;
}
