export function collectNotificationDevices<Attention>(devices: readonly {
  deviceId: string;
  name: string;
  snapshot?: { incomplete: boolean; snapshotUnavailable: boolean };
  snapshotError: boolean;
  live?: { attention?: Attention; incomplete: boolean };
}[]) {
  const pushedByDevice = new Map<string, Attention>();
  const failedChecks: { deviceId: string; name: string; unavailable: boolean }[] = [];
  for (const { deviceId, name, snapshot, snapshotError, live } of devices) {
    if (live?.attention !== undefined) pushedByDevice.set(deviceId, live.attention);
    if (snapshotError || snapshot?.incomplete || live?.incomplete) {
      failedChecks.push({ deviceId, name, unavailable: !live && (snapshotError || snapshot?.snapshotUnavailable === true) });
    }
  }
  return { pushedByDevice, failedChecks };
}
