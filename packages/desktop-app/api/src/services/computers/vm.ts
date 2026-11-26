import type { VmComputer, VmPlatform } from './model';

export type VmResult<Value = void> = { ok: true; value: Value } | {
  ok: false;
  code: 'not-available' | 'invalid-state' | 'insufficient-resources' | 'engine-failed';
  reason: string;
};

export type VmTransport = {
  origin: string;
  close(): Promise<void>;
};

export interface VmModule {
  /** Allocate owned VM files from the verified base image without starting the VM. Fails on unsupported hosts, conflicting custody, image verification or allocation errors. */
  create(computer: VmComputer): Promise<VmResult>;
  /** Start an existing VM after admission; success means the engine is running, not that guest setup completed. Fails for missing files, invalid state, capacity or engine startup errors. */
  start(computer: VmComputer): Promise<VmResult>;
  /** Shut down and confirm exit before releasing capacity. Fails if ownership cannot be verified, shutdown times out or the engine remains active. */
  stop(computer: VmComputer): Promise<VmResult>;
  /** Grow a stopped VM's disk to the requested GB and arrange guest volume growth where needed. Fails on shrink, active VM, insufficient space or disk/volume errors. */
  resizeDisk(computer: VmComputer, diskGB: number): Promise<VmResult>;
  /** Delete a stopped VM's owned assets only. Fails if active, custody is uncertain or cleanup cannot be confirmed. */
  delete(computer: VmComputer): Promise<VmResult>;
  /** Idempotently install and verify the runtime inside the owned running guest. Fails on guest readiness, artifact verification, install or runtime verification errors; does not sign in for the guest. */
  firstBootBootstrap(computer: VmComputer): Promise<VmResult>;
  /** Return a closeable authenticated loopback route bound to the install and VM, without exposing guest tokens. Fails if the guest is down, custody or authentication fails, or the relay cannot bind. */
  openLocalTransport(computer: VmComputer): Promise<VmResult<VmTransport>>;
}

function unavailableModule(platform: string): VmModule {
  const unavailable = async (): Promise<Extract<VmResult, { ok: false }>> => ({
    ok: false, code: 'not-available', reason: `${platform} VM engine is not available on this build.`,
  });
  return {
    create: unavailable, start: unavailable, stop: unavailable, resizeDisk: unavailable,
    delete: unavailable, firstBootBootstrap: unavailable, openLocalTransport: unavailable,
  };
}

export const vmModules: Readonly<Record<VmPlatform, VmModule>> = {
  darwin: unavailableModule('macOS Virtualization'),
  win32: unavailableModule('Windows OpenVMM'),
};
