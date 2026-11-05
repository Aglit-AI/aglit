// The TestFlight Dev shell can load development JS without native DevSettings
// initializing/enabling Fast Refresh. Reuse RN's one HMR client in that case.
import { Alert, AppState, NativeModules, Platform } from 'react-native';
import { reloadAppAsync } from 'expo';
import { reportMobileDevVoice } from './devVoiceDiagnostics';

export function connectPrivateMetroRefresh() {
  if (!__DEV__) return;
  const raw = NativeModules.SourceCode?.scriptURL ?? NativeModules.SourceCode?.getConstants?.()?.scriptURL;
  let source;
  try { source = new URL(raw); } catch { return; }
  if (source.protocol !== 'https:' || source.hostname !== 'metro.aglit.app') return;
  const HMRClient = require('react-native/Libraries/Utilities/HMRClient').default;
  const DevSettings = require('react-native/Libraries/Utilities/DevSettings').default;
  const key = '__aglitPrivateMetroRefresh';
  globalThis[key]?.();
  const originalReload = DevSettings.reload;
  const originalRefresh = DevSettings.onFastRefresh;
  const originalSetup = HMRClient.setup;
  const reload = reason => {
    void reloadAppAsync(reason).catch(() => {
      reportMobileDevVoice('hmr-reload-failed');
      Alert.alert('Reload failed', 'Close and reopen Aglit (Dev) to reconnect Metro.');
    });
  };
  // Expo's reload hook also works in signed builds whose native DevSettings
  // implementation is a no-op. React Refresh uses this same JS object.
  DevSettings.reload = reason => reload(reason || 'Refresh private Metro source');
  DevSettings.onFastRefresh = () => {
    reportMobileDevVoice('hmr-applied');
    originalRefresh?.();
  };
  // A late native setup must reuse the client initialized by the JS fallback.
  HMRClient.setup = (...args) => {
    try { HMRClient.enable(); }
    catch (error) {
      if (!String(error?.message).includes('Expected HMRClient.setup() call at startup.')) throw error;
      args[4] = true;
      originalSetup.apply(HMRClient, args);
    }
  };
  let lastFailure, ready = false;
  const check = () => {
    if (AppState.currentState !== 'active') return;
    try {
      try { HMRClient.enable(); }
      catch (error) {
        // Native initialization runs after the entry module. The delayed check
        // only supplies setup if RN explicitly reports that it never ran.
        if (!String(error?.message).includes('Expected HMRClient.setup() call at startup.')) throw error;
        HMRClient.setup(Platform.OS, source.pathname.slice(1), source.hostname, source.port || null, true, 'https');
        reportMobileDevVoice('hmr-initialized');
      }
      if (!ready) reportMobileDevVoice('hmr-enabled');
      ready = true;
      lastFailure = undefined;
    } catch (error) {
      const message = String(error?.message || 'Native Fast Refresh is unavailable')
        .replace(/https?:\/\/[^\s"'<>]+/gi, '[Metro URL]').slice(0, 1200);
      if (message === lastFailure) return;
      lastFailure = message;
      reportMobileDevVoice('hmr-error', { message });
      Alert.alert('Native live refresh disconnected', message, [
        { text: 'Keep current app', style: 'cancel' },
        { text: 'Reload native source', onPress: () => reload('Reconnect private Metro Fast Refresh') },
      ]);
    }
  };
  const timer = setTimeout(check, 1000);
  const interval = setInterval(check, 15000);
  const subscription = AppState.addEventListener('change', check);
  globalThis[key] = () => {
    clearTimeout(timer); clearInterval(interval); subscription.remove();
    DevSettings.reload = originalReload;
    DevSettings.onFastRefresh = originalRefresh;
    HMRClient.setup = originalSetup;
  };
}
