import { describe, expect, it } from '@jest/globals';

import {
  clearPinnedRemoteDeviceId,
  getPinnedRemoteDeviceId,
  normalizeRemoteDeviceId,
  setPinnedRemoteDeviceId,
} from './remoteSessionStorage';

describe('remoteSessionStorage', () => {
  it('rejects agent and workspace scoped keys as remote device ids', () => {
    expect(normalizeRemoteDeviceId('agent:aglit-agle-agent')).toBeNull();
    expect(normalizeRemoteDeviceId('workspace:5c380cb04542b8c3a1d56ae108cd7c7d')).toBeNull();
    expect(normalizeRemoteDeviceId(' 6274c588cc041450 ')).toBe('6274c588cc041450');
  });

  it('clears poisoned pinned remote device ids instead of returning them', () => {
    setPinnedRemoteDeviceId('agent:aglit-agle-agent');
    expect(getPinnedRemoteDeviceId()).toBeNull();

    setPinnedRemoteDeviceId('6274c588cc041450');
    expect(getPinnedRemoteDeviceId()).toBe('6274c588cc041450');

    clearPinnedRemoteDeviceId();
  });
});
