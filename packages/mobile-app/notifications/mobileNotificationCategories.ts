import * as Notifications from 'expo-notifications';

let categoryWrites: Promise<void> = Promise.resolve();

// Expo's iOS category manager awaits the initial category read before replacing
// the complete set. Concurrent writes can each replace it with a stale snapshot.
// Share this queue with local task alerts so neither path removes the other's actions.
export function setMobileNotificationCategoryAsync(
  ...args: Parameters<typeof Notifications.setNotificationCategoryAsync>
): ReturnType<typeof Notifications.setNotificationCategoryAsync> {
  const result = categoryWrites.then(() => Notifications.setNotificationCategoryAsync(...args));
  categoryWrites = result.then(
    () => {},
    error => { console.warn('[Notifications] Category registration failed', args[0], error); }
  );
  return result;
}
