/// <reference types="jest" />

import { decideRemoteSessionRepair } from './remote-session-repair';

describe('remote session repair decisions', () => {
  it('rebinding after e2e decrypt failure preserves persisted device keys', () => {
    expect(decideRemoteSessionRepair({ reason: 'e2e_decrypt_failed' })).toEqual({
      reason: 'e2e_decrypt_failed',
      action: 'bootstrap_or_regenerate_keys',
      clearDeviceKeys: false,
      clearRemoteSession: true,
      forceNewChallenge: false,
    });
  });

  it('client key mismatch still forces key regeneration', () => {
    expect(decideRemoteSessionRepair({ reason: 'client_key_mismatch' })).toMatchObject({
      clearDeviceKeys: true,
      clearRemoteSession: true,
      forceNewChallenge: true,
    });
  });
});
