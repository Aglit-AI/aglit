export const DEVICE_METADATA_REFRESH_MS = 60_000;

export const areDeviceTelemetryEqual = (
  left: { lastSeen?: string; specs?: object },
  right: { lastSeen?: string; specs?: object }
): boolean =>
  left.lastSeen === right.lastSeen &&
  JSON.stringify(left.specs ?? null) === JSON.stringify(right.specs ?? null);

/** One foreground refresh loop per consumer. Pausing/stopping releases timers. */
export const createDeviceMetadataRefresher = (
  refresh: () => void | Promise<void>,
  onError: (error: unknown) => void = () => undefined
): { setActive: (active: boolean) => void; stop: () => void } => {
  let timer: ReturnType<typeof setInterval> | undefined;
  let active = false;
  let stopped = false;
  let inFlight = false;
  const run = async () => {
    if (!active || stopped || inFlight) return;
    inFlight = true;
    try {
      await refresh();
    } catch (error) {
      onError(error);
    } finally {
      inFlight = false;
    }
  };
  const clear = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  return {
    setActive(next) {
      if (stopped || next === active) return;
      active = next;
      clear();
      if (active) {
        void run();
        timer = setInterval(() => void run(), DEVICE_METADATA_REFRESH_MS);
      }
    },
    stop() {
      stopped = true;
      active = false;
      clear();
    },
  };
};
