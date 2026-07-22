const normalizeRequestedDevice = value =>
  String(value || '')
    .trim()
    .replace(/^id=/i, '')
    .replace(/^name=/i, '');

const deviceUdid = device =>
  String(device?.hardwareProperties?.udid || device?.identifier || '').trim();

const deviceName = device =>
  String(device?.deviceProperties?.name || device?.hardwareProperties?.marketingName || '').trim();

const listPhysicalIosDevices = devices =>
  (Array.isArray(devices) ? devices : []).filter(device => {
    const platform = String(device?.hardwareProperties?.platform || '').trim();
    const pairingState = String(device?.connectionProperties?.pairingState || '').toLowerCase();
    return platform === 'iOS' && pairingState !== 'unpaired' && Boolean(deviceUdid(device));
  });

const selectPhysicalIosDevice = (devices, requested) => {
  const normalized = normalizeRequestedDevice(requested);
  if (/simulator|platform\s*=\s*ios simulator/i.test(normalized)) {
    throw new Error('iOS Simulator destinations are forbidden; connect a physical iPhone.');
  }
  const physicalDevices = listPhysicalIosDevices(devices);
  if (!normalized) return null;
  const match = physicalDevices.find(
    device => deviceUdid(device) === normalized || deviceName(device) === normalized
  );
  if (!match) {
    throw new Error(
      `Requested iOS target is not a connected physical iPhone: ${normalized}`
    );
  }
  return match;
};

module.exports = {
  deviceName,
  deviceUdid,
  listPhysicalIosDevices,
  selectPhysicalIosDevice,
};
