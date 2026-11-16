type EmployeeDevice = { deviceId: string; employeeId?: string | null };

/** Resolve only against the signed-in account's device list. The runtime still authorizes the chat. */
export function resolveEmployeeChatDevice<T extends EmployeeDevice>(
  devices: readonly T[], employeeId: string, selectedDeviceId: string | null | undefined, concreteChat: boolean
): T | null {
  const assigned = devices.filter(device => device.employeeId === employeeId);
  return assigned.find(device => device.deviceId === selectedDeviceId) ??
    (assigned.length === 1 ? assigned[0] : null) ??
    // For a secondary agent's concrete chat, the link can carry the original runtime.
    (selectedDeviceId ? devices.find(device => device.deviceId === selectedDeviceId &&
      (concreteChat || !device.employeeId)) : null) ?? null;
}
