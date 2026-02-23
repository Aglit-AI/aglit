import { registerRootComponent } from 'expo';

import App from './App';
import { initMobileDatadog, trackMobileError } from './datadog';
// Initialize i18n before rendering - must be imported early
import './i18n';

initMobileDatadog();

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
