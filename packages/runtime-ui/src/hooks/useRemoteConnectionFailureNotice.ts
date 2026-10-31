import { useEffect, useState } from 'react';

const CONNECTION_FAILURE_NOTICE_DELAY_MS = 2_000;

type Notice = { deviceId: string | null; startedAt: number | null; elapsed: boolean };

/** Delay only the failure notice; never changes authentication or runtime readiness. */
export function useRemoteConnectionFailureNotice({ deviceId, failed, recovered, reset }: {
  deviceId: string | null;
  failed: boolean;
  recovered: boolean;
  reset: boolean;
}): boolean {
  const [notice, setNotice] = useState<Notice>({ deviceId, startedAt: null, elapsed: false });
  let current = notice;
  if (notice.deviceId !== deviceId || (recovered || reset) && notice.startedAt !== null) {
    current = { deviceId, startedAt: null, elapsed: false };
    setNotice(current);
  } else if (failed && !recovered && !reset && notice.startedAt === null) {
    current = { deviceId, startedAt: Date.now(), elapsed: false };
    setNotice(current);
  }
  const { startedAt, elapsed } = current;
  useEffect(() => {
    if (startedAt === null || elapsed) return;
    const timer = window.setTimeout(() => {
      setNotice(value => value.deviceId === deviceId && value.startedAt === startedAt
        ? { ...value, elapsed: true } : value);
    }, Math.max(0, CONNECTION_FAILURE_NOTICE_DELAY_MS - (Date.now() - startedAt)));
    return () => window.clearTimeout(timer);
  }, [deviceId, startedAt, elapsed]);
  // Keep the original deadline across automatic retries, which unmount the notice.
  return failed && !recovered && !reset && !elapsed;
}
