import type { CustomerLocalDraft, CustomerLocalSetupState } from './customer-local-setup-contract';
import type { CustomerHostVmControlState } from './customer-host-vm-control';
import {customerHostStartupAction,customerHostUnfinishedSetupCheckpoint,type CustomerHostStartupCheckpoint} from './customer-host-vm-lifecycle';
import type { CustomerHostVmLifecycleAdapter } from './customer-host-vm-lifecycle';
import type { CustomerHostEnvironment } from './customer-host-environment';

export const CUSTOMER_HOST_PLATFORM_CONTRACT_VERSION = 2 as const;
export type CustomerHostPlatform = 'mac' | 'windows';

/** Native catalog identity, not a Tart/Hyper-V name, path, credential or access grant. */
export interface CustomerHostComputer {
  readonly id: string;
  readonly name: string;
  readonly platform: CustomerHostPlatform;
  readonly environment: CustomerHostEnvironment;
  readonly controls: CustomerHostVmControlState;
}

/** Native-only vendor media selected by an independently admitted OS owner.
 * It grants neither a Windows license nor access to an existing computer. */
export interface CustomerHostInstallationMedia {
  readonly platform: CustomerHostPlatform;
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}
export interface CustomerHostInstallationMediaAdapter {
  selectInstallationMedia(signal: AbortSignal): Promise<CustomerHostInstallationMedia | null>;
}

/** Main-process migration target for both platform implementations.
 * Each operation must resolve the computer in this OS owner's native catalog.
 * Implementations retain existing enrollment, credential and process custody.
 * Do not expose this native adapter or its private connection to a renderer.
 */
export interface CustomerHostPlatformAdapter {
  readonly version: typeof CUSTOMER_HOST_PLATFORM_CONTRACT_VERSION;
  readonly platform: CustomerHostPlatform;
  readonly environment: CustomerHostEnvironment;
  readonly lifecycle?: CustomerHostVmLifecycleAdapter;
  listComputers(): Promise<readonly CustomerHostComputer[]>;
  /** Allocate a separate identity/profile/disk; never reset an existing computer. */
  createComputer(signal: AbortSignal): Promise<CustomerHostComputer>;
  getSetupState(computerId: string, signal: AbortSignal): Promise<CustomerLocalSetupState>;
  /** Native durable record only. This selects a flow; it never grants VM access. */
  getStartupCheckpoint?(computerId:string,signal:AbortSignal):Promise<CustomerHostStartupCheckpoint>;
  saveConfiguration(computerId: string, draft: CustomerLocalDraft, signal: AbortSignal): Promise<void>;
  /** Prefer an existing guest login. Never replace credentials already copied there. */
  hasCodexLogin(computerId: string, signal: AbortSignal): Promise<boolean>;
  /** Official OAuth; provision the official sign-in dependency without a manual app prerequisite. */
  signInCodex(computerId: string, signal: AbortSignal): Promise<void>;
  /** Run the native bootstrap scripts automatically, with dependencies inside the guest. */
  bootstrapComputer(computerId: string, signal: AbortSignal): Promise<void>;
  /** Select the existing computer in the shared public API product UI. */
  selectComputer(computerId: string, signal: AbortSignal): Promise<void>;
  startComputer(computerId: string, signal: AbortSignal): Promise<void>;
  /** Shut down this guest only; keep its identity, disk, profile and credentials. */
  shutdownComputer(computerId: string, signal: AbortSignal): Promise<void>;
  /** Stop owned setup work and preserve its recoverable checkpoint. */
  cancelSetup(computerId: string): Promise<void>;
  dispose(): void;
}

/** Bootstrap capability implemented by native setup before catalog migration.
 * This is the same continuation used by the full platform adapter; native
 * callbacks remain responsible for resolving the original enrolled computer.
 */
export type CustomerHostBootstrapAdapter<Result = void> =
  Pick<CustomerHostPlatformAdapter, 'hasCodexLogin' | 'signInCodex'> & {
    bootstrapComputer(computerId: string, signal: AbortSignal): Promise<Result>;
    getStartupCheckpoint?(computerId:string,signal:AbortSignal):Promise<CustomerHostStartupCheckpoint>;
    resumeComputer?(computerId:string,signal:AbortSignal):Promise<Result>;
  };

export async function bootstrapCustomerHostComputer<Result>(adapter: CustomerHostBootstrapAdapter<Result>,
  computerId: string, signal: AbortSignal,
  progress: (phase: CustomerHostSetupProgress) => void = () => {}): Promise<Result> {
  signal.throwIfAborted();
  if (!computerId) throw Error('Original native computer required');
  if(adapter.getStartupCheckpoint&&customerHostStartupAction(await adapter.getStartupCheckpoint(computerId,signal))==='resume'){
    signal.throwIfAborted();if(!adapter.resumeComputer)throw Error('Original native resume capability required');
    progress('connecting');const result=await adapter.resumeComputer(computerId,signal);signal.throwIfAborted();return result;
  }
  signal.throwIfAborted();
  const signedIn = await adapter.hasCodexLogin(computerId, signal);
  signal.throwIfAborted();
  if (!signedIn) {
    progress('signing-in');
    await adapter.signInCodex(computerId, signal);
    signal.throwIfAborted();
    if (!await adapter.hasCodexLogin(computerId, signal)) throw Error('Codex sign-in did not finish');
    signal.throwIfAborted();
  }
  progress('bootstrapping');
  const result = await adapter.bootstrapComputer(computerId, signal);
  signal.throwIfAborted();
  return result;
}

export type CustomerHostSetupProgress = 'connecting' | 'signing-in' | 'bootstrapping' | 'ready' | 'needs-attention';
export interface CustomerHostSetupResult {
  readonly computerId: string;
  readonly state: 'ready' | 'needs-attention';
  readonly setup: CustomerLocalSetupState;
}

function ready(setup: CustomerLocalSetupState): boolean {
  return setup.vm.configuration?.state === 'ready' && setup.vm.runtime?.state === 'ready' &&
    setup.vm.nativeValidation?.state === 'validated';
}

/** A configured guest can open its product UI to perform native onboarding.
 * This does not promote installation to validated readiness. */
export function canOpenCustomerHostProduct(setup: CustomerLocalSetupState): boolean {
  return setup.vm.state === 'enrolled' && Boolean(setup.vm.configuration?.agentId) &&
    ['installed', 'ready'].includes(setup.vm.configuration?.state ?? '') &&
    setup.vm.runtime?.state === 'ready' &&
    // Windows tool readiness belongs to Desktop and cannot block reconnecting
    // its already configured product. This grants no native tool authority.
    (setup.platform.os === 'windows' || !setup.vm.nativeValidation ||
      ['waiting-for-native-onboarding', 'validating', 'validated'].includes(setup.vm.nativeValidation.state));
}

/** One platform-neutral continuation: reuse login or OAuth, bootstrap, then public UI.
 * A successful installer/script exit alone never completes setup.
 */
export async function finishCustomerHostComputerSetup(adapter: CustomerHostPlatformAdapter,
  computerId: string, signal: AbortSignal,
  progress: (phase: CustomerHostSetupProgress) => void = () => {}): Promise<CustomerHostSetupResult> {
  signal.throwIfAborted();
  if (adapter.version !== CUSTOMER_HOST_PLATFORM_CONTRACT_VERSION ||
      !['development', 'canary', 'production'].includes(adapter.environment) ||
      !(await adapter.listComputers()).some(computer => computer.id === computerId && computer.platform === adapter.platform && computer.environment === adapter.environment))
    throw Error('Original native computer required');
  signal.throwIfAborted();
  let setup = await adapter.getSetupState(computerId, signal);
  signal.throwIfAborted();
  const configuration=setup.vm.configuration;
  const checkpoint:CustomerHostStartupCheckpoint=adapter.getStartupCheckpoint?await adapter.getStartupCheckpoint(computerId,signal):configuration?.agentId&&['installed','ready'].includes(configuration.state)
    ?{state:'configured',agentId:configuration.agentId}
    // Legacy Windows error markers can mean an unknown saved installation.
    // Only the Mac's known unfinished attempt may use the error retry fallback.
    :adapter.platform==='windows'&&configuration?.state==='error'?{state:'uncertain'}
      :customerHostUnfinishedSetupCheckpoint(configuration,setup.vm.setupComplete);
  signal.throwIfAborted();
  if(customerHostStartupAction(checkpoint)==='resume'){
    if(!ready(setup)&&!canOpenCustomerHostProduct(setup)){
      await adapter.startComputer(computerId,signal);
      signal.throwIfAborted();setup=await adapter.getSetupState(computerId,signal);signal.throwIfAborted();
    }
    if(checkpoint.state!=='configured'||setup.vm.configuration?.agentId!==checkpoint.agentId||!canOpenCustomerHostProduct(setup))
      throw Error('The original mini computer could not reconnect; its apps, accounts and history were preserved');
  } else if (!ready(setup) && !canOpenCustomerHostProduct(setup)) {
    await bootstrapCustomerHostComputer(adapter, computerId, signal, progress);
    setup = await adapter.getSetupState(computerId, signal);
    signal.throwIfAborted();
  }
  if (!ready(setup)) {
    // Native browser proof needs an active conversation in this product UI.
    // Open the configured guest without claiming that proof has completed.
    if (canOpenCustomerHostProduct(setup)) await adapter.selectComputer(computerId, signal);
    signal.throwIfAborted();
    progress('needs-attention');
    return { computerId, state: 'needs-attention', setup };
  }
  await adapter.selectComputer(computerId, signal);
  signal.throwIfAborted();
  progress('ready');
  return { computerId, state: 'ready', setup };
}

/** New employee always allocates a distinct computer before the same setup flow. */
export async function createCustomerHostComputer(adapter: CustomerHostPlatformAdapter, signal: AbortSignal,
  progress?: (phase: CustomerHostSetupProgress) => void): Promise<CustomerHostSetupResult> {
  signal.throwIfAborted();
  if (adapter.version !== CUSTOMER_HOST_PLATFORM_CONTRACT_VERSION || !['development', 'canary', 'production'].includes(adapter.environment))
    throw Error('Supported native Host adapter required');
  const previous = new Set((await adapter.listComputers()).map(computer => computer.id));
  signal.throwIfAborted();
  const computer = await adapter.createComputer(signal);
  signal.throwIfAborted();
  if (computer.platform !== adapter.platform || computer.environment !== adapter.environment || previous.has(computer.id))
    throw Error('A separate new computer is required');
  return finishCustomerHostComputerSetup(adapter, computer.id, signal, progress);
}
