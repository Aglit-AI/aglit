export const selectRemoteDeviceMetadataCandidates = <T extends { deviceId: string }>(
  devices: readonly T[],
  selectedDeviceId: string | null
): readonly T[] => {
  const normalizedDeviceId = selectedDeviceId?.trim() || '';
  if (!normalizedDeviceId) {
    return devices;
  }

  const selectedDevice = devices.find(device => device.deviceId.trim() === normalizedDeviceId);
  return selectedDevice ? [selectedDevice] : [];
};

export const resolveRemoteEmployeeSelectionView = (view: string): 'tasks' | 'new-chat' =>
  view === 'tasks' ? 'tasks' : 'new-chat';
