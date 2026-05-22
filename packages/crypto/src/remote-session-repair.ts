import {
  getRemoteSessionErrorReason,
  isRemoteSessionSetupRequiredError,
  isRemoteSessionSetupRequiredReason,
} from './remote-session-client';

export {
  getRemoteSessionErrorReason,
  isRemoteSessionSetupRequiredError,
  isRemoteSessionSetupRequiredReason,
};

export type RemoteSessionRepairAction =
  | 'none'
  | 'regenerate_keys'
  | 'bootstrap_or_regenerate_keys'
  | 'complete_two_factor'
  | 'clear_session_and_complete_two_factor';

export type RemoteSessionRepairDecision = {
  reason: string | null;
  action: RemoteSessionRepairAction;
  clearDeviceKeys: boolean;
  clearRemoteSession: boolean;
  forceNewChallenge: boolean;
};

const KEY_CORRUPTION_REASONS = new Set([
  'signing_key_missing',
  'signature_required',
  'invalid_signature',
  'signature_expired',
  'invalid_timestamp',
  'nonce_reused',
  'no_signing_key',
  'request signing key is required for this session.',
]);

const ENCRYPTION_REPAIR_REASONS = new Set([
  'no_encryption_key',
  'encryption_required',
  'client_key_mismatch',
  'e2e_decrypt_failed',
]);

const SESSION_REAUTH_REASONS = new Set([
  'challenge_required',
  'challenge_revoked',
  'revoked',
  'expired',
  'invalid_session',
  'missing_session',
]);

export const decideRemoteSessionRepair = (input: {
  reason?: unknown;
  error?: unknown;
}): RemoteSessionRepairDecision => {
  const reason = getRemoteSessionErrorReason(input.error) ?? getRemoteSessionErrorReason({
    code: input.reason,
  });

  if (!reason || !isRemoteSessionSetupRequiredReason(reason)) {
    return {
      reason,
      action: 'none',
      clearDeviceKeys: false,
      clearRemoteSession: false,
      forceNewChallenge: false,
    };
  }

  if (KEY_CORRUPTION_REASONS.has(reason)) {
    return {
      reason,
      action: 'regenerate_keys',
      clearDeviceKeys: true,
      clearRemoteSession: true,
      forceNewChallenge: true,
    };
  }

  if (ENCRYPTION_REPAIR_REASONS.has(reason)) {
    return {
      reason,
      action: 'bootstrap_or_regenerate_keys',
      clearDeviceKeys: reason === 'client_key_mismatch' || reason === 'e2e_decrypt_failed',
      clearRemoteSession: true,
      forceNewChallenge: reason === 'client_key_mismatch' || reason === 'e2e_decrypt_failed',
    };
  }

  if (SESSION_REAUTH_REASONS.has(reason)) {
    return {
      reason,
      action: 'complete_two_factor',
      clearDeviceKeys: false,
      clearRemoteSession: true,
      forceNewChallenge: true,
    };
  }

  return {
    reason,
    action: 'clear_session_and_complete_two_factor',
    clearDeviceKeys: true,
    clearRemoteSession: true,
    forceNewChallenge: true,
  };
};

export const shouldClearRemoteSessionDeviceKeys = (reason: unknown): boolean =>
  decideRemoteSessionRepair({ reason }).clearDeviceKeys;

export const shouldAttemptSilentRemoteSessionRepair = (reason: unknown): boolean =>
  decideRemoteSessionRepair({ reason }).action === 'bootstrap_or_regenerate_keys';
