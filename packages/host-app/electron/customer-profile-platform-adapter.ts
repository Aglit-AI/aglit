import {app} from 'electron';
import path from 'node:path';
import {customerHostEnvironments} from '../../host-setup-shared/src/contracts/customer-host-environment';
import type { CustomerLocalSetupState } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import { CUSTOMER_HOST_PLATFORM_CONTRACT_VERSION, finishCustomerHostComputerSetup, canOpenCustomerHostProduct,
  type CustomerHostPlatformAdapter, type CustomerHostComputer } from '../../host-setup-shared/src/contracts/customer-host-platform-adapter';
import type {CustomerHostVmLifecycleState,CustomerHostStartupCheckpoint} from '../../host-setup-shared/src/contracts/customer-host-vm-lifecycle';
import type { CustomerNativeVmControls } from './customer-host-vm-control';
import { customerMiniComputerRoot, customerSelectedMiniComputer } from './customer-mini-computers';

/** One native process owns one catalog profile. New employee allocates its
 * profile in the native menu before launching this process. Never switch a live
 * process's storage, enrollment or credentials to another catalog entry.
 */
export function customerProfilePlatformAdapter(deps: {
  profile: string;
  platform: 'mac' | 'windows';
  assertOwner(): void;
  controls: Pick<CustomerNativeVmControls, 'state' | 'execute'>;
  invoke(action: string, input?: unknown): Promise<unknown>;
  create(signal: AbortSignal): Promise<unknown>;
  canResumeCreation?(): Promise<boolean>;
  hasCodexLogin(signal: AbortSignal): Promise<boolean>;
  signInCodex(signal: AbortSignal): Promise<void>;
  select(signal: AbortSignal): Promise<void>;
  cancel(): Promise<void>;
  getStartupCheckpoint?(signal:AbortSignal):Promise<CustomerHostStartupCheckpoint>;
  lifecycle?:{[K in 'readState'|'prepareSuspendMode'|'suspendComputer'|'resumeComputer']:(signal:AbortSignal)=>Promise<CustomerHostVmLifecycleState>};
}) {
  const environment = !app.isPackaged ? 'development' as const :
    path.basename(customerMiniComputerRoot(deps.profile)) === customerHostEnvironments.canary.profileName ? 'canary' as const : 'production' as const;
  let closed = false;
  let cancelling: Promise<void> | undefined;
  const cancelOwned = () => cancelling ??= deps.cancel().finally(() => { cancelling = undefined; });
  const resolve = () => {
    deps.assertOwner();
    if (closed) throw Error('Original native computer required');
    const profile = customerSelectedMiniComputer(deps.profile, deps.assertOwner);
    return { id: profile.id ?? 'primary', name: `Mini computer ${profile.number}` };
  };
  const run = async <T>(id: string, signal: AbortSignal, action: () => Promise<T>,cancelOnAbort=true): Promise<T> => {
    signal.throwIfAborted();
    if (resolve().id !== id) throw Error('Original native computer required');
    let cancellation: Promise<void> | undefined;
    const abort = () => { if(cancelOnAbort){cancellation ??= cancelOwned();void cancellation.catch(() => {});} };
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      const value = await action();
      signal.throwIfAborted();
      if (resolve().id !== id) throw Error('Original native computer changed');
      return value;
    } finally {
      signal.removeEventListener('abort', abort);
      if (cancellation) await cancellation;
    }
  };
  const read = async (): Promise<CustomerLocalSetupState> => {
    const setup = await deps.invoke('state') as CustomerLocalSetupState;
    // Existing platform checkpoints call a configured application "installed".
    // Derive readiness only from that checkpoint AND the existing live proof;
    // do not persist a second flag or promote script completion to readiness.
    if (setup.vm.configuration?.state === 'installed' && setup.vm.configuration.employeeId &&
        setup.vm.runtime?.state === 'ready' && setup.vm.nativeValidation?.state === 'validated')
      return { ...setup, vm: { ...setup.vm, configuration: { ...setup.vm.configuration, state: 'ready' } } };
    return setup;
  };
  const computer = async (): Promise<CustomerHostComputer> => ({ ...resolve(), platform: deps.platform, environment,
    controls: await deps.controls.state() });
  const adapter: CustomerHostPlatformAdapter = {
    version: CUSTOMER_HOST_PLATFORM_CONTRACT_VERSION,
    platform: deps.platform, environment,
    ...(deps.lifecycle?{lifecycle:{
      readState:(id:string,signal:AbortSignal)=>run(id,signal,()=>deps.lifecycle!.readState(signal),false),
      prepareSuspendMode:(id:string,signal:AbortSignal)=>run(id,signal,()=>deps.lifecycle!.prepareSuspendMode(signal),false),
      suspendComputer:(id:string,signal:AbortSignal)=>run(id,signal,()=>deps.lifecycle!.suspendComputer(signal),false),
      resumeComputer:(id:string,signal:AbortSignal)=>run(id,signal,()=>deps.lifecycle!.resumeComputer(signal),false),
    }}:{}),
    async listComputers() { resolve(); return (await read()).vm.state === 'new' ? [] : [await computer()]; },
    async createComputer(signal) {
      const id = resolve().id;
      return run(id, signal, async () => {
        const state=(await read()).vm.state;
        if(state!=='new'&&!((state==='creating'||state==='setup')&&await deps.canResumeCreation?.()))throw Error('Allocate a separate native profile for a new employee');
        signal.throwIfAborted();
        await deps.create(signal);
        if ((await read()).vm.state === 'new') throw Error('Native computer creation did not finish');
        return computer();
      });
    },
    getSetupState: (id, signal) => run(id, signal, read),
    ...(deps.getStartupCheckpoint?{getStartupCheckpoint:(id:string,signal:AbortSignal)=>run(id,signal,()=>deps.getStartupCheckpoint!(signal),false)}:{}),
    saveConfiguration: (id, draft, signal) => run(id, signal, async () => { await deps.invoke('save', draft); }),
    hasCodexLogin: (id, signal) => run(id, signal, () => deps.hasCodexLogin(signal)),
    signInCodex: (id, signal) => run(id, signal, () => deps.signInCodex(signal)),
    bootstrapComputer: (id, signal) => run(id, signal, async () => {
      const setup = await read();
      signal.throwIfAborted();
      // Waiting for native onboarding is resumable; never import accounts or
      // reinstall configured apps merely to poll browser validation.
      if (!setup.vm.configuration?.employeeId || !['installed', 'ready'].includes(setup.vm.configuration.state))
        await deps.invoke('activate-native');
    }),
    selectComputer: (id, signal) => run(id, signal, async () => {
      const setup = await read();
      if (!canOpenCustomerHostProduct(setup)) throw Error('Original configured native guest required');
      signal.throwIfAborted();
      await deps.select(signal);
    }),
    startComputer: (id, signal) => run(id, signal, () => deps.controls.execute('start')),
    shutdownComputer: (id, signal) => run(id, signal, () => deps.controls.execute('stop')),
    async cancelSetup(id) { if (resolve().id !== id) throw Error('Original native computer required'); await cancelOwned(); },
    dispose() { closed = true; },
  };
  return { adapter, currentId: () => resolve().id,
    finish: (signal: AbortSignal) => finishCustomerHostComputerSetup(adapter, resolve().id, signal) };
}
