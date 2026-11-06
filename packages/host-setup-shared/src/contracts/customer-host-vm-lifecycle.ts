/** Host close saves owned state; explicit Stop requests guest OS shutdown. */
export type CustomerHostVmCloseIntent = 'user-stop' | 'host-close';

/** Native lifecycle capabilities are reported by the original computer's adapter.
 * Suspend saves running state; it must never silently fall back to shutdown.
 * A saved machine stays on its original physical host and retains its disk,
 * identity, profile and credential custody. Network sessions can reconnect.
 */
export interface CustomerHostVmLifecycleState {
  readonly state: 'running' | 'stopped' | 'suspended' | 'unavailable';
  readonly suspend: 'supported' | 'requires-stopped-configuration' | 'unsupported';
  readonly limitation: 'virtual-audio-disabled' | 'suspendable-mode-required' | 'unverified-saved-state' | null;
}

/** Mac implements native save/restore; Windows can implement Hyper-V Save-VM.
 * Neither an environment name nor a presentation ID supplies authorization.
 * Each operation must resolve the original computer in native owner custody.
 */
export interface CustomerHostVmLifecycleAdapter {
  readState(computerId: string, signal: AbortSignal): Promise<CustomerHostVmLifecycleState>;
  /** Explicit stopped-machine change. Report limitations before offering it. */
  prepareSuspendMode(computerId: string, signal: AbortSignal): Promise<CustomerHostVmLifecycleState>;
  suspendComputer(computerId: string, signal: AbortSignal): Promise<CustomerHostVmLifecycleState>;
  resumeComputer(computerId: string, signal: AbortSignal): Promise<CustomerHostVmLifecycleState>;
}

/** A native adapter normalizes its admitted durable checkpoint. Presentation
 * readiness and a disconnected transport must never select setup again. */
export type CustomerHostStartupCheckpoint =
  | {readonly state:'new'}
  | {readonly state:'configured';readonly employeeId:string}
  | {readonly state:'uncertain'};
export class CustomerHostStartupRecoveryError extends Error {
  constructor(){super('The original mini computer setup checkpoint needs recovery; its apps, accounts and history were preserved');}
}
/** A failed, unfinished attempt can continue on its original enrolled computer.
 * Completed or ambiguous records still require their original agent receipt. */
export function customerHostUnfinishedSetupCheckpoint(configuration?:{readonly state:string;readonly employeeId?:string},setupComplete=false):CustomerHostStartupCheckpoint {
  return !setupComplete && (!configuration || configuration.state==='error'&&configuration.employeeId===undefined)
    ?{state:'new'}:{state:'uncertain'};
}
export function customerHostStartupAction(checkpoint:CustomerHostStartupCheckpoint):'setup'|'resume' {
  if(!checkpoint||typeof checkpoint!=='object'||Array.isArray(checkpoint))throw new CustomerHostStartupRecoveryError();
  if(checkpoint.state==='new'&&Object.keys(checkpoint).join(',')==='state')return 'setup';
  if(checkpoint.state==='configured'&&Object.keys(checkpoint).sort().join(',')==='employeeId,state'&&
      typeof checkpoint.employeeId==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(checkpoint.employeeId))return 'resume';
  throw new CustomerHostStartupRecoveryError();
}

/** Original native adapters retain all authorization and process custody. Save
 * failure stays a failure; app close never falls back to guest shutdown. */
export async function closeCustomerHostVm(intent:CustomerHostVmCloseIntent,adapter:{
  save():Promise<void>;stop():Promise<void>;
}):Promise<void> {
  if(intent==='host-close')await adapter.save();
  else if(intent==='user-stop')await adapter.stop();
  else throw Error('Explicit native VM close intent required');
}
