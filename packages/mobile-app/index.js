import { registerRootComponent } from 'expo';
import { LogBox } from 'react-native';

import App from './App';
import { initMobileDatadog, trackMobileError } from './datadog';
import { configureMobileNotificationSetup } from './notifications/mobileNotificationSetup';
import { connectPrivateMetroRefresh } from './voice/privateMetroRefresh';
// Initialize i18n before rendering - must be imported early
import './i18n';

initMobileDatadog();
configureMobileNotificationSetup();

if (__DEV__) {
  connectPrivateMetroRefresh();
  LogBox.ignoreLogs([
    'The app is running using the Legacy Architecture.',
    'has a shadow set but cannot calculate shadow efficiently',
    'SafeAreaView has been deprecated',
    '[mobile-web-shell] Remote session repair',
  ]);
}

if (typeof ErrorUtils !== 'undefined' && ErrorUtils.setGlobalHandler) {
  const originalHandler = ErrorUtils.getGlobalHandler?.();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    console.error('Unhandled JS exception', error, `isFatal: ${isFatal}`);
    void trackMobileError(error, isFatal);
    if (originalHandler) {
      originalHandler(error, isFatal);
    }
  });
}

registerRootComponent(App);
