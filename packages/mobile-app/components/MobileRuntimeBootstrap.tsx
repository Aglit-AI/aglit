import { useEffect } from 'react';
import { LogBox } from 'react-native';
import { initMobileDatadog, trackMobileError } from '../datadog';
import { configureMobileNotificationSetup } from '../notifications/mobileNotificationSetup';
import { connectPrivateMetroRefresh } from '../voice/privateMetroRefresh';
// Evaluate language setup before App renders, inside a React refresh boundary.
import '../i18n';

type NativeErrorHandler = (error: Error, isFatal?: boolean) => void;

/** Startup dependencies must end at a component boundary, not index.js. */
export function MobileRuntimeBootstrap() {
  useEffect(() => {
    initMobileDatadog();
    configureMobileNotificationSetup();
    const disconnectRefresh = __DEV__ ? connectPrivateMetroRefresh() : undefined;
    if (__DEV__) LogBox.ignoreLogs([
      'The app is running using the Legacy Architecture.',
      'has a shadow set but cannot calculate shadow efficiently',
      'SafeAreaView has been deprecated',
      '[mobile-web-shell] Remote session repair',
    ]);
    const errorUtils = (globalThis as typeof globalThis & { ErrorUtils?: {
      getGlobalHandler?: () => NativeErrorHandler;
      setGlobalHandler?: (handler: NativeErrorHandler) => void;
    } }).ErrorUtils;
    const originalHandler = errorUtils?.getGlobalHandler?.();
    const handler: NativeErrorHandler = (error, isFatal) => {
      console.error('Unhandled JS exception', error, `isFatal: ${isFatal}`);
      void trackMobileError(error, isFatal);
      originalHandler?.(error, isFatal);
    };
    errorUtils?.setGlobalHandler?.(handler);
    return () => {
      disconnectRefresh?.();
      if (originalHandler && errorUtils?.getGlobalHandler?.() === handler) {
        errorUtils.setGlobalHandler?.(originalHandler);
      }
    };
  }, []);
  return null;
}
