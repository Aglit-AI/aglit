/** Private signed operator input. No target constants or caller-selected runtime action. */
import schema from './recovery-input.schema.json';
import { parseFactoryJson, validateCustomerMacFactorySourceValue } from '../../../../../packages/host-app/electron/customer-mac-factory-contract';
export interface RecoveryInput {
  kind: 'aglit-customer-mac-preserved-identify-recovery-input-v1'; toolingSourceCommit: string;
  candidateRoot: string; restoreId: string; vmId: string; materialSha256: string;
  originalAcceptanceReceiptSha256: string; originalAppAsarSha256: string; originalOperationSha256: string;
  installationIdFileSha256: string; stableOwnerCanonicalSha256: string; physicalHostBindingSha256: string;
  transportHelperSha256: string; lifetimeHelperSha256: string; configurationSha256: string; postFailedBootDiskSha256: string; postFailedBootNvramSha256: string; tartSha256: string;
}
export function parseRecoveryInput(raw: string): Readonly<RecoveryInput> {
  const value = parseFactoryJson(raw);
  validateCustomerMacFactorySourceValue(value, schema);
  return Object.freeze(value as RecoveryInput);
}
export const recoveryPhases = ['runtime-input', 'publisher', 'existing-owner', 'original-operation', 'retained-images',
  'native-payloads', 'capacity', 'guardian-admission', 'owned-liveness', 'tart-config-held-lsof', 'control-socket',
  'native-channel-admission', 'identify-transport', 'identify-proof', 'channel-close', 'guardian-stop',
  'owned-children-settled', 'post-owned-config-holder', 'post-custody', 'finished'] as const;
export type RecoveryPhase = typeof recoveryPhases[number];
export type RecoveryFailure = 'guard' | 'deadline' | 'cancelled' | 'native-failure' | 'cleanup';
