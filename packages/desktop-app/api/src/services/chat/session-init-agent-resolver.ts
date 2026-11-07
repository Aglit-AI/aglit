import type { EmployeeManagementService } from '../agent/employee-management-service';

/** Resolve a saved employee or the installed employee; session authorization remains with the caller. */
export async function resolveInitSessionEmployeeId(
  employeeManagementService: EmployeeManagementService,
  explicitEmployeeId: string | null
): Promise<string | null> {
  const employeeId = explicitEmployeeId?.trim();
  if (!employeeId) return (await employeeManagementService.getInstalledEmployee()).id;
  const employee = await employeeManagementService.getAgent(employeeId, {
    skipProviderHydration: true,
  });
  return employee?.id ?? null;
}
