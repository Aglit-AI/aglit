import './utils/mobileStartupTrace';
import { registerRootComponent } from 'expo';
import App from './App';

import { Platform } from 'react-native';
import { registerAndroidNotificationReplies } from './notifications/androidNotificationReplyRuntime';
import { enableAndroidBackgroundNotificationReplies } from './notifications/mobileNotificationSetup';

// Android starts this entrypoint without mounting App for notification actions.
if (Platform.OS === 'android') {
  void registerAndroidNotificationReplies().then(ready => {
    if (ready) enableAndroidBackgroundNotificationReplies();
  }).catch(() => console.warn('[Notifications] Background Reply is unavailable'));
}
registerRootComponent(App);
