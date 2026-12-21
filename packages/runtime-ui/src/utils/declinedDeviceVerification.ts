// Computers whose verification was cancelled in this page. Automatic selection
// tries them last; choosing one explicitly still opens its verification.
const declinedDeviceIds = new Set<string>();

export function declineDeviceVerification(deviceId: string | null | undefined): void {
  const id = deviceId?.trim();
  if (id) declinedDeviceIds.add(id);
}

export function isDeviceVerificationDeclined(deviceId: string): boolean {
  return declinedDeviceIds.has(deviceId.trim());
}
