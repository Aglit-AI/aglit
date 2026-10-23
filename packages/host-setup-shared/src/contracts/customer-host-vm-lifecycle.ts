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
