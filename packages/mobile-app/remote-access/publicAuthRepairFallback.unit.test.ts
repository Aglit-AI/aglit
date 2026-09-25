import { describe, expect, it } from '@jest/globals';

import {
  isMobileWebLoginUrl,
  shouldRequireNativeLoginAfterRemoteRepair,
  shouldShowNativeLoginScreen,
} from './publicAuthRepairFallback';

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

describe('shouldShowNativeLoginScreen', () => {
  it('shows native login when no session exists', () => {
    expect(shouldShowNativeLoginScreen(false, false)).toBe(true);
  });

  it('shows native login when public auth is required even if remote state was preserved', () => {
    expect(shouldShowNativeLoginScreen(true, true)).toBe(true);
  });

  it('keeps the authenticated webview only when a session exists and public auth is ready', () => {
    expect(shouldShowNativeLoginScreen(true, false)).toBe(false);
  });
});

describe('isMobileWebLoginUrl', () => {
  it('detects the shared web login query', () => {
    expect(isMobileWebLoginUrl('https://console.aglit.ai/?login=1')).toBe(true);
    expect(
      isMobileWebLoginUrl('https://console.aglit.ai/devices/abc/chats?workspaceId=ws&login=1')
    ).toBe(true);
  });

  it('ignores authenticated product routes', () => {
    expect(isMobileWebLoginUrl('https://console.aglit.ai/devices/abc/chats')).toBe(false);
    expect(isMobileWebLoginUrl(null)).toBe(false);
  });
});
