import { describe, expect, it } from '@jest/globals';

import { shouldRequireNativeLoginAfterRemoteRepair } from './publicAuthRepairFallback';

describe('shouldRequireNativeLoginAfterRemoteRepair', () => {
  it('exits a preserved chat only after public auth is known missing and repair fails', () => {
    expect(shouldRequireNativeLoginAfterRemoteRepair(false, true)).toBe(true);
  });

  it('keeps the recovered chat when repair succeeds', () => {
    expect(shouldRequireNativeLoginAfterRemoteRepair(true, true)).toBe(false);
  });

  it('does not convert an unrelated remote repair failure into a logout', () => {
    expect(shouldRequireNativeLoginAfterRemoteRepair(false, false)).toBe(false);
  });
});
