import registry from '../../../pipeline-app/data/managed-device-registry.json';

/** Release roles are operator configuration; device names and IDs are never defaults. */
export function pipelineDeviceBinding(role: 'controller' | 'desktop-mac' | 'desktop-win') {
  const matches = registry.filter(device => device.tags?.includes(`pipeline:${role}`));
  if (matches.length !== 1 || !matches[0].deviceIdentity?.publicKey || !matches[0].rolloutHostDns || !matches[0].dns)
    throw Error('Original Pipeline role binding unavailable: ' + role);
  const device = matches[0];
  return { deviceId: device.deviceId, deviceName: device.deviceName, physicalHost: device.rolloutHostDns!,
    publicKey: device.deviceIdentity!.publicKey, origin: `https://${device.dns}` };
}
