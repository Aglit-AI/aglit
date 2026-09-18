import { describe, expect, it } from '@jest/globals';
import { shouldLoadOptionalAuthUserProfile } from '../auth-profile-enrichment';

describe('shouldLoadOptionalAuthUserProfile', () => {
  it('loads the registry profile only for identity surfaces', () => {
    expect(shouldLoadOptionalAuthUserProfile('/me')).toBe(true);
    expect(shouldLoadOptionalAuthUserProfile('/api/users/me')).toBe(true);
    expect(shouldLoadOptionalAuthUserProfile('/me/session-transfer')).toBe(true);
    expect(shouldLoadOptionalAuthUserProfile('/api/users/me/session-transfer')).toBe(true);
    expect(shouldLoadOptionalAuthUserProfile('/remote-access/api/session/sync')).toBe(true);
  });

  it('skips USER_REGISTRY on hot poll and model paths', () => {
    expect(shouldLoadOptionalAuthUserProfile('/api/models/v1/responses')).toBe(false);
    expect(shouldLoadOptionalAuthUserProfile('/me/devices')).toBe(false);
    expect(shouldLoadOptionalAuthUserProfile('/api/users/me/devices')).toBe(false);
    expect(
      shouldLoadOptionalAuthUserProfile(
        '/remote-access/api/employees/abc/chats/chat/remote-desktop/realtime/sessions'
      )
    ).toBe(false);
    expect(
      shouldLoadOptionalAuthUserProfile(
        '/remote-access/api/chats/chat/remote-desktop/webrtc/sessions/s1/events'
      )
    ).toBe(false);
  });
});
