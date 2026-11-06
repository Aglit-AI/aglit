/** Routing identity only. The native owner-bound receipt supplies authority. */
export const customerWindowsPreservedRootEmployeeId = 'root-agent';
export const customerWindowsConfiguredEmployeeIdPattern =
  '^(?:root-agent|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$';
export function isCustomerWindowsConfiguredEmployeeId(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(customerWindowsConfiguredEmployeeIdPattern).test(value);
}

export function parseCustomerWindowsConfiguredAgent(value: unknown, installationId: string): {employeeId: string; preservedRoot?: true} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Native guest configuration unavailable');
  const v = value as Record<string, unknown>;
  const root = v.employeeId === customerWindowsPreservedRootEmployeeId;
  const keys = root ? 'employeeId,configured,local_installation_id,preservedRoot' : 'employeeId,configured,local_installation_id';
  if (Object.keys(v).sort().join(',') !== keys || v.local_installation_id !== installationId ||
      v.configured !== true || !isCustomerWindowsConfiguredEmployeeId(v.employeeId) || root && v.preservedRoot !== true)
    throw Error('Closed native guest configuration required');
  return {employeeId: v.employeeId, ...(root ? {preservedRoot: true as const} : {})};
}
