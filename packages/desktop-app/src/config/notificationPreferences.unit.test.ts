import {
  DEFAULT_USER_NOTIFICATION_PREFERENCES,
  cacheUserNotificationPreferences,
  getUserNotificationPreferences,
} from './notificationPreferences';

jest.mock('../lib/publicApiClient', () => ({
  createDesktopPublicApiClient: () => ({ invoke: jest.fn() }),
}));

it.each(['notificationsFromICs', 'notificationsFromManagers', 'crossAgentCommunication'] as const)(
  'preserves a disabled %s preference when loading and updating other settings',
  async key => {
    const loaded = cacheUserNotificationPreferences({ [key]: false });
    expect(loaded[key]).toBe(false);
    const updated = cacheUserNotificationPreferences({ ...loaded, taskCreated: false });
    expect(updated[key]).toBe(false);
    expect(updated.taskCreated).toBe(false);
    expect(await getUserNotificationPreferences()).toEqual(updated);
  }
);

it('uses backend defaults for legacy accounts while email copies remain opt-in', () => {
  const preferences = cacheUserNotificationPreferences({ taskCreated: false });
  expect(preferences).toEqual({ ...DEFAULT_USER_NOTIFICATION_PREFERENCES, taskCreated: false });
  expect(preferences.notificationsFromICs).toBe(true);
  expect(preferences.notificationsFromManagers).toBe(true);
  expect(preferences.crossAgentCommunication).toBe(true);
  expect(preferences.emailNotifications).toBe(false);
});
