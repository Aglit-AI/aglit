// Computers whose verification was cancelled in this page. Automatic checks leave
// them alone; choosing one or pressing Retry clears it and verifies again.
const declinedDeviceIds = new Set<string>();

export function declineDeviceVerification(deviceId: string | null | undefined): void {
  const id = deviceId?.trim();
  if (id) declinedDeviceIds.add(id);
}

export function isDeviceVerificationDeclined(deviceId: string): boolean {
  return declinedDeviceIds.has(deviceId.trim());
}

export function clearDeclinedDeviceVerification(deviceId: string | null | undefined): void {
  const id = deviceId?.trim();
  if (id) declinedDeviceIds.delete(id);
}
