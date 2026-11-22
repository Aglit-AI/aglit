import { useEffect, useRef } from 'react';
import { useDocumentVisibility } from './useDocumentVisibility';
import { useTaskQueryIdentity } from './useTaskQueryIdentity';
import {
  subscribeDeviceChanges,
  type DeviceChangeTopic,
} from './internal/deviceChangesSubscription';

export type { DeviceChangeTopic };

/**
 * Re-read a device surface when the device says it changed, instead of on a timer.
 * `refresh` runs once when the stream (re)connects or the page becomes visible again,
 * then only on change notices. Notices are coalesced per `minIntervalMs`.
 */
export function useDeviceChanges(
  topic: DeviceChangeTopic,
  refresh: () => void,
  options: { enabled?: boolean; deviceId?: string | null; minIntervalMs?: number; fallbackIntervalMs?: number } = {}
): void {
  const { enabled = true, deviceId, minIntervalMs = 0, fallbackIntervalMs } = options;
  const identity = useTaskQueryIdentity(deviceId);
  const isVisible = useDocumentVisibility();
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  // The owner's own mount read covers the first subscription; later ones (page shown
  // again, account or device switch) may have missed notices while unsubscribed.
  const subscribedRef = useRef(false);
  useEffect(() => {
    if (!enabled || !identity.ready || !isVisible) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fallback: ReturnType<typeof setInterval> | undefined;
    let lastAt = 0;
    const run = () => {
      timer = undefined;
      lastAt = Date.now();
      refreshRef.current();
    };
    const release = subscribeDeviceChanges(
      identity.key,
      deviceId ? { deviceId } : undefined,
      topic,
      () => {
        if (timer) return;
        timer = setTimeout(run, Math.max(0, lastAt + minIntervalMs - Date.now()));
      },
      fallbackIntervalMs ? needed => {
        if (needed && !fallback) fallback = setInterval(run, fallbackIntervalMs);
        if (!needed && fallback) { clearInterval(fallback); fallback = undefined; }
      } : undefined
    );
    if (subscribedRef.current) timer = setTimeout(run, 0);
    subscribedRef.current = true;
    return () => {
      clearTimeout(timer);
      clearInterval(fallback);
      release();
    };
  }, [enabled, identity.ready, identity.key, isVisible, deviceId, topic, minIntervalMs, fallbackIntervalMs]);
}
