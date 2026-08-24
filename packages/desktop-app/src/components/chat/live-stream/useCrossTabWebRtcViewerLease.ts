import { useEffect, useRef, useState } from 'react';

export const WEBRTC_VIEWER_LEASE_TTL_MS = 15_000;
export const WEBRTC_VIEWER_LEASE_REFRESH_MS = 5_000;

type ViewerLeaseRecord = {
  ownerId: string;
  expiresAt: number;
};

const createOwnerId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `viewer-${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

export const getCrossTabWebRtcViewerLeaseKey = (streamKey: string): string =>
  `aglit:webrtc-viewer-lease:${streamKey}`;

export const parseCrossTabWebRtcViewerLease = (raw: string | null): ViewerLeaseRecord | null => {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as { ownerId?: unknown; expiresAt?: unknown };
    if (
      typeof parsed.ownerId !== 'string' ||
      !parsed.ownerId ||
      typeof parsed.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt)
    ) {
      return null;
    }
    return { ownerId: parsed.ownerId, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
};

export const canAcquireCrossTabWebRtcViewerLease = ({
  current,
  now,
  ownerId,
  preempt,
}: {
  current: ViewerLeaseRecord | null;
  now: number;
  ownerId: string;
  preempt: boolean;
}): boolean => preempt || !current || current.ownerId === ownerId || current.expiresAt <= now;

/**
 * Keeps one media-consuming viewer for a stream within a browser origin. A focused tab may
 * deliberately take ownership from an older tab; hidden tabs release immediately and preserve
 * their last decoded frame through the normal viewer teardown path.
 */
export const useCrossTabWebRtcViewerLease = ({
  enabled,
  streamKey,
}: {
  enabled: boolean;
  streamKey: string | null;
}): boolean => {
  const ownerIdRef = useRef(createOwnerId());
  const [ownsLease, setOwnsLease] = useState(false);

  useEffect(() => {
    if (!enabled || !streamKey || typeof window === 'undefined') {
      setOwnsLease(false);
      return;
    }

    const leaseKey = getCrossTabWebRtcViewerLeaseKey(streamKey);
    const ownerId = ownerIdRef.current;

    const readLease = (): ViewerLeaseRecord | null => {
      try {
        return parseCrossTabWebRtcViewerLease(window.localStorage.getItem(leaseKey));
      } catch {
        return null;
      }
    };

    const claim = (preempt: boolean): boolean => {
      const timestamp = Date.now();
      const current = readLease();
      if (
        !canAcquireCrossTabWebRtcViewerLease({
          current,
          now: timestamp,
          ownerId,
          preempt,
        })
      ) {
        setOwnsLease(false);
        return false;
      }
      try {
        window.localStorage.setItem(
          leaseKey,
          JSON.stringify({ ownerId, expiresAt: timestamp + WEBRTC_VIEWER_LEASE_TTL_MS })
        );
        const confirmed = readLease()?.ownerId === ownerId;
        setOwnsLease(confirmed);
        return confirmed;
      } catch {
        // Storage can be disabled in embedded/private contexts. The existing in-document viewer
        // claim still prevents duplicate component mounts, so remain functional there.
        setOwnsLease(true);
        return true;
      }
    };

    const release = () => {
      try {
        if (readLease()?.ownerId === ownerId) {
          window.localStorage.removeItem(leaseKey);
        }
      } catch {
        // Best-effort cross-tab coordination; viewer teardown remains authoritative locally.
      }
      setOwnsLease(false);
    };

    const isVisible = () =>
      typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const isFocused = () => typeof document === 'undefined' || document.hasFocus();

    const reconcile = (preemptFocused = false) => {
      if (!isVisible()) {
        release();
        return;
      }
      claim(preemptFocused && isFocused());
    };

    const handleVisibilityChange = () => reconcile(true);
    const handleFocus = () => reconcile(true);
    const handlePageHide = () => release();
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== leaseKey) {
        return;
      }
      const current = parseCrossTabWebRtcViewerLease(event.newValue);
      if (current?.ownerId === ownerId) {
        setOwnsLease(true);
        return;
      }
      setOwnsLease(false);
      if (!current || current.expiresAt <= Date.now()) {
        reconcile(false);
      }
    };

    reconcile(true);
    const refreshTimer = window.setInterval(() => {
      const current = readLease();
      if (current?.ownerId === ownerId) {
        if (isVisible()) {
          claim(false);
        } else {
          release();
        }
        return;
      }
      if (!current || current.expiresAt <= Date.now()) {
        reconcile(false);
      } else {
        setOwnsLease(false);
      }
    }, WEBRTC_VIEWER_LEASE_REFRESH_MS);

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.clearInterval(refreshTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('storage', handleStorage);
      try {
        if (readLease()?.ownerId === ownerId) {
          window.localStorage.removeItem(leaseKey);
        }
      } catch {
        // Best effort only.
      }
    };
  }, [enabled, streamKey]);

  return ownsLease;
};
