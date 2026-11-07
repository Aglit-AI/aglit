import { getMobileDevelopmentSourceUrl } from '../config/mobileRuntimeConfig';
// The TestFlight Dev shell can load development JS without native DevSettings
// initializing/enabling Fast Refresh. Reuse RN's one HMR client in that case.
import { Alert, AppState, Keyboard, Platform } from 'react-native';
import { reloadAppAsync } from 'expo';
import { reportMobileDevVoice } from './devVoiceDiagnostics';

const holdKey = '__aglitPrivateMetroRefreshHolds';
const refreshHolds = () => globalThis[holdKey] ??= { tokens: new Set(), check: null };

// Keep in-progress authentication on its current module graph. RN queues HMR
// updates while disabled and applies them normally once the interaction ends.
export function holdPrivateMetroRefresh() {
  if (!__DEV__) return () => {};
  const state = refreshHolds();
  const token = {};
  state.tokens.add(token);
  state.check?.();
  return () => { state.tokens.delete(token); state.check?.(); };
}


export function connectPrivateMetroRefresh() {
  if (!__DEV__) return;
  let source = getMobileDevelopmentSourceUrl();
  if (!source) return;
  // The native loader's cached URL can differ from the graph Metro evaluated.
  // Metro's sourceURL preserves the actual entry and every transform/graph flag.
  // Capture the outer entry frame once; later HMR frames name individual modules.
  const sourceKey = '__aglitEvaluatedMetroEntry';
  if (!globalThis[sourceKey]) {
    const parseErrorStack = require('react-native/Libraries/Core/Devtools/parseErrorStack').default;
    for (const frame of parseErrorStack(new Error().stack)) {
      if (typeof frame.file !== 'string') continue;
      try {
        // React Native uses JSC-safe URLs to preserve queries in iOS stacks.
        const evaluated = new URL(frame.file.replace('//&', '?'));
        if (evaluated.origin !== source.origin || !evaluated.pathname.endsWith('.bundle') ||
            evaluated.searchParams.get('dev') !== 'true' ||
            evaluated.searchParams.get('platform') !== Platform.OS ||
            evaluated.searchParams.get('modulesOnly') === 'true' ||
            evaluated.searchParams.get('runModule') === 'false') continue;
        globalThis[sourceKey] = evaluated.href;
      } catch { /* Native or non-bundle stack frame. */ }
    }
  }
  if (globalThis[sourceKey]) {
    const evaluated = new URL(globalThis[sourceKey]);
    if (evaluated.origin === source.origin) source = evaluated;
  }
  const HMRClient = require('react-native/Libraries/Utilities/HMRClient').default;
  const DevSettings = require('react-native/Libraries/Utilities/DevSettings').default;
  const key = '__aglitPrivateMetroRefresh';
  globalThis[key]?.();
  const originalReload = DevSettings.reload;
  const originalRefresh = DevSettings.onFastRefresh;
  const originalSetup = HMRClient.setup;
  const setupEvaluatedGraph = args => originalSetup.apply(HMRClient, [
    ...args.slice(0, 6), source.href,
  ]);
  const holds = refreshHolds();
  const isPaused = () => holds.tokens.size > 0 || Keyboard.isVisible?.() === true;
  const setRefreshState = () => isPaused() ? HMRClient.disable() : HMRClient.enable();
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
    try { setRefreshState(); }
    catch (error) {
      if (!String(error?.message).includes('Expected HMRClient.setup() call at startup.')) throw error;
      args[4] = !isPaused();
      setupEvaluatedGraph(args);
    }
  };
  let lastFailure, ready = false;
  const check = () => {
    if (AppState.currentState !== 'active') return;
    try {
      try { setRefreshState(); }
      catch (error) {
        // Native initialization runs after the entry module. The delayed check
        // only supplies setup if RN explicitly reports that it never ran.
        if (!String(error?.message).includes('Expected HMRClient.setup() call at startup.')) throw error;
        HMRClient.setup(Platform.OS, source.pathname.slice(1), source.hostname, source.port || null, !isPaused(), source.protocol.slice(0, -1));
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
  holds.check = check;
  const keyboardShown = Keyboard.addListener('keyboardDidShow', check);
  const keyboardHidden = Keyboard.addListener('keyboardDidHide', check);
  const timer = setTimeout(check, 1000);
  const interval = setInterval(check, 15000);
  const subscription = AppState.addEventListener('change', check);
  globalThis[key] = () => {
    clearTimeout(timer); clearInterval(interval); subscription.remove();
    keyboardShown.remove(); keyboardHidden.remove();
    if (holds.check === check) holds.check = null;
    DevSettings.reload = originalReload;
    DevSettings.onFastRefresh = originalRefresh;
    HMRClient.setup = originalSetup;
  };
  return globalThis[key];
}
