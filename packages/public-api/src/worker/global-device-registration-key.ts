export const globalRemoteDeviceKey = (deviceId: string): string =>
  `workspace-device:global:device:${encodeURIComponent(deviceId.trim())}`;
