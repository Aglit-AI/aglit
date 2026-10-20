/** Routing identity only. The native owner-bound receipt supplies authority. */
export const customerWindowsPreservedRootAgentId = 'root-agent';
export const customerWindowsConfiguredAgentIdPattern =
  '^(?:root-agent|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$';
export function isCustomerWindowsConfiguredAgentId(value: unknown): value is string {
  return typeof value === 'string' && new RegExp(customerWindowsConfiguredAgentIdPattern).test(value);
}

export function parseCustomerWindowsConfiguredAgent(value: unknown, installationId: string): {agentId: string; preservedRoot?: true} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Native guest configuration unavailable');
  const v = value as Record<string, unknown>;
  const root = v.agentId === customerWindowsPreservedRootAgentId;
  const keys = root ? 'agentId,configured,local_installation_id,preservedRoot' : 'agentId,configured,local_installation_id';
  if (Object.keys(v).sort().join(',') !== keys || v.local_installation_id !== installationId ||
      v.configured !== true || !isCustomerWindowsConfiguredAgentId(v.agentId) || root && v.preservedRoot !== true)
    throw Error('Closed native guest configuration required');
  return {agentId: v.agentId, ...(root ? {preservedRoot: true as const} : {})};
}
