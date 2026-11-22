/** Refresh open project pickers when the native project catalog changes. */
export function subscribePhoneSync(listener: () => void) {
  window.addEventListener('aglit-native-projects-changed', listener);
  return () => window.removeEventListener('aglit-native-projects-changed', listener);
}
