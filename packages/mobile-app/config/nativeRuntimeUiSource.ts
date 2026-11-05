import { NativeModules } from 'react-native';
import { REMOTE_SURFACE_HOST_URL } from './mobileRuntimeConfig';

// QA shells carry this read-only origin in native build configuration. Standalone
// JS stays dev=false; neither a webpage nor a launch URL can enable the adapter.
const qaSourceOrigin: unknown = NativeModules.MobileRuntimeUiSourceModule?.qaSourceOrigin;
function configuredQaOrigin(): string | undefined {
  if (qaSourceOrigin === undefined || qaSourceOrigin === '') return undefined;
  if (typeof qaSourceOrigin !== 'string') throw new Error('Invalid native QA renderer origin');
  const url = new URL(qaSourceOrigin);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash || qaSourceOrigin.includes('?') || qaSourceOrigin.includes('#')) {
    throw new Error('Native QA renderer requires an HTTPS origin');
  }
  return url.origin;
}

export const QA_NATIVE_RUNTIME_UI_ORIGIN = configuredQaOrigin();
export const NATIVE_RUNTIME_UI_HOST_URL = QA_NATIVE_RUNTIME_UI_ORIGIN ||
  (__DEV__ && process.env.EXPO_PUBLIC_NATIVE_RUNTIME_UI_URL) || REMOTE_SURFACE_HOST_URL;
