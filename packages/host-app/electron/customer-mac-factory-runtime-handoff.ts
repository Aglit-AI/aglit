import type { CustomerTartLifetimeContext } from './customer-tart-lifetime';
import type { CustomerLocalOsPrincipal } from '../../desktop-app/electron/customer-local-os-owner';
import type { LocalMacGuestOptions } from '../../desktop-app/electron/local-mac-guest';
import { validateCustomerMacFactorySourceValue } from './customer-mac-factory-contract';
import schema from './customer-mac-factory-runtime-handoff.schema.json';

export interface CustomerMacFactoryRuntimeProvenance {
  kind: 'aglit-customer-mac-factory-runtime-provenance-v1'; vmId: string; cloneId: string; factoryId: string;
  workerSourceCommit: string; catalogSha256: string; archiveSha256: string; enrollmentSha256: string;
  checkpointSha256: string; cloneConfigurationSha256: string; cloneVZIdentifierSha256: string;
  knownHostsSha256: string; guestGeneratedUid: string;
}
export function validateCustomerMacFactoryRuntimeProvenance(value: unknown): Readonly<CustomerMacFactoryRuntimeProvenance> {
  validateCustomerMacFactorySourceValue(value, schema); return Object.freeze({ ...(value as CustomerMacFactoryRuntimeProvenance) });
}
/** Main-only retained original capability, never IPC/metadata/renderer input.
 * IDs and provenance digests cannot create or replace these native closures. */
export interface NativeCustomerMacFactoryRuntime {
  readonly vmId: string; readonly restoreId: string; readonly owner: Readonly<CustomerLocalOsPrincipal>;
  readonly options: Readonly<LocalMacGuestOptions>; readonly provenance: Readonly<CustomerMacFactoryRuntimeProvenance>;
  readonly signal: AbortSignal;
  /** Set only after a stopped original VM received a fresh native lifetime and desktop proof. */
  readonly recovered?: true;
  readonly continuedForUpdate?:true;
  readonly warmForUpdate?:true;
  readonly continuation?:Readonly<CustomerTartLifetimeContext>;
  assertLive(): Promise<void>;
  privateAddress(signal?: AbortSignal): Promise<string>;
  /** Cleanup remains exact-owned even after normal activation revocation. */
  stopOriginal(): Promise<void>;
}
