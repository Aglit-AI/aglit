import { describe, expect, it, jest } from '@jest/globals';
import {
  loadOptionalAuthUserProfile,
  shouldLoadOptionalAuthUserProfile,
} from '../auth-profile-enrichment';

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

import { UserInformationService } from '../../core/services/user-information-service';
import { createInMemoryKV } from '../../worker/__tests__/helpers/in-memory-kv';

describe('optional profile cache across requests', () => {
  it('reuses profiles across fresh services, isolates namespaces, and refreshes after 30 seconds', async () => {
    const kv = createInMemoryKV();
    const other = createInMemoryKV();
    const user = { id: 'u', userId: 'public-u', firstName: 'Alice' };
    await kv.put('user:u', JSON.stringify(user));
    await other.put('user:u', JSON.stringify({ ...user, firstName: 'Bob' }));
    const get = jest.spyOn(kv, 'get');
    const service = () => new UserInformationService(kv as any);
    const now = jest.spyOn(Date, 'now').mockReturnValue(100_000);
    try {
      const simultaneous = await Promise.all([
        loadOptionalAuthUserProfile(service(), 'u', kv),
        loadOptionalAuthUserProfile(service(), 'u', kv),
      ]);
      expect(simultaneous[0]).toMatchObject({ firstName: 'Alice' });
      expect(await loadOptionalAuthUserProfile(service(), 'u', kv)).toMatchObject({
        firstName: 'Alice',
      });
      expect(get).toHaveBeenCalledTimes(1);
      expect(
        await loadOptionalAuthUserProfile(new UserInformationService(other as any), 'u', other)
      ).toMatchObject({ firstName: 'Bob' });
      await kv.put('user:u', JSON.stringify({ ...user, firstName: 'Updated' }));
      now.mockReturnValue(130_001);
      expect(await loadOptionalAuthUserProfile(service(), 'u', kv)).toMatchObject({
        firstName: 'Updated',
      });
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('treats missing profiles as cached optional data without authenticating a user', async () => {
    const kv = createInMemoryKV();
    const get = jest.spyOn(kv, 'get');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(
        await loadOptionalAuthUserProfile(new UserInformationService(kv as any), 'missing', kv)
      ).toBeNull();
      expect(
        await loadOptionalAuthUserProfile(new UserInformationService(kv as any), 'missing', kv)
      ).toBeNull();
      expect(get).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});
