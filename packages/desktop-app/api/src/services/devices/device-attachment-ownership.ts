import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';

/** Explicit reattachment can replace a retired assignment on this original host.
 * The caller must first admit the current native owner, read the same private
 * workspace store, and rediscover/validate the device's unchanged native route.
 * Inventory reads never translate identities or change ownership.
 */
export function canReplaceDeviceAttachment(
  previous: { employeeId: string; primaryLaptopDeviceId: string },
  scope: { employeeId: string; primaryLaptopDeviceId: string },
  assignments: readonly EmployeeDeviceAssignment[]
): boolean {
  if (previous.primaryLaptopDeviceId !== scope.primaryLaptopDeviceId) return false;
  const current = assignments.filter(entry => entry.employeeId === scope.employeeId);
  if (current.length !== 1 || current[0].primaryLaptopDeviceId !== scope.primaryLaptopDeviceId)
    return false;
  return previous.employeeId === scope.employeeId ||
    !assignments.some(entry => entry.employeeId === previous.employeeId);
}
