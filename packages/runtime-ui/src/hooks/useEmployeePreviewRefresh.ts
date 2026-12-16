import { useCallback, useSyncExternalStore } from 'react';

import { isDeviceLatestFrameRequest } from '../components/shared/deviceLatestFrame';
import { useDocumentVisibility } from './useDocumentVisibility';

export const EMPLOYEE_PREVIEW_REFRESH_INTERVAL_MS = 30_000;

const subscribers = new Set<() => void>();
let refreshVersion = Date.now().toString();
let refreshTimer: ReturnType<typeof setInterval> | null = null;

const readRefreshVersion = () => refreshVersion;
const subscribeIdle = () => () => undefined;

const publishRefresh = () => {
  refreshVersion = Date.now().toString();
  subscribers.forEach(subscriber => subscriber());
};

const subscribeRefresh = (subscriber: () => void) => {
  subscribers.add(subscriber);
  if (refreshTimer === null) {
    // Reopening the picker inside one interval can reuse the same authenticated read.
    if (Date.now() - Number(refreshVersion) >= EMPLOYEE_PREVIEW_REFRESH_INTERVAL_MS) {
      publishRefresh();
    }
    refreshTimer = setInterval(publishRefresh, EMPLOYEE_PREVIEW_REFRESH_INTERVAL_MS);
  }
  return () => {
    subscribers.delete(subscriber);
    if (subscribers.size === 0 && refreshTimer !== null) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  };
};

/** One frame-only clock shared by thumbnails and their bounded authenticated prefetch. */
export function useEmployeePreviewRefresh(enabled: boolean): string {
  const visible = useDocumentVisibility();
  const subscribe = useCallback(
    (subscriber: () => void) =>
      enabled && visible ? subscribeRefresh(subscriber) : subscribeIdle(),
    [enabled, visible]
  );
  // Keep the last version while hidden: reverting the URL would start another image request.
  return useSyncExternalStore(subscribe, readRefreshVersion, readRefreshVersion);
}

export function appendEmployeePreviewRefreshParam(src: string, version = refreshVersion): string {
  if (!isDeviceLatestFrameRequest(src)) return src;
  try {
    const url = new URL(
      src,
      typeof window !== 'undefined' ? window.location.origin : 'http://aglit.local'
    );
    // Roster URLs can omit captureMode, which makes the desktop start a live capture.
    // Use the saved frame and refresh SecureImage's cache once per shared preview tick.
    url.searchParams.set('captureMode', 'cached');
    url.searchParams.set('devicePreviewVersion', version);
    return /^https?:\/\//i.test(src) ? url.toString() : `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return src;
  }
}
