/** The desktop harness supplies browser, computer, file and shell capabilities. */
export const AGLIT_MCP_TOOL_IDS = [
  'p1_system', 'p1_employee', 'p1_task', 'p1_todo', 'p1_chat', 'p1_passwords',
] as const;

export function isAglitMcpTool(toolId: string): boolean {
  return (AGLIT_MCP_TOOL_IDS as readonly string[]).includes(toolId);
}

/** Canary restrictions only narrow the local bridge; backend authorization remains authoritative. */
export function selectDeployCanaryAgent(metadata: unknown): string {
  const payload = metadata as { success?: unknown; agents?: unknown } | null;
  if (payload?.success !== true || !Array.isArray(payload.agents)) {
    throw new Error('Candidate agent metadata is unavailable');
  }
  const eligible = payload.agents
    .filter(
      (agent: any) =>
        typeof agent?.id === 'string' &&
        agent.id.trim() &&
        agent.id.trim() !== 'root-agent' &&
        agent.hidden !== true &&
        (agent.isDefault === true ||
          (agent.managedSource && typeof agent.managedSource === 'object'))
    )
    .sort(
      (a: any, b: any) =>
        Number(b.isDefault === true) - Number(a.isDefault === true) || a.id.localeCompare(b.id)
    );
  if (!eligible.length)
    throw new Error(
      'No configured visible non-root employee is available for deployment verification'
    );
  return eligible[0].id;
}

/** Select directly from code-owned workspace resources; mutable agent storage is not authoritative. */
export function selectDeployCanaryAgentFromManagedResources(
  entries: ReadonlyArray<{ agent: unknown }>,
  localEmployeeIds?: ReadonlySet<string>
): string {
  return selectDeployCanaryAgent({
    success: true,
    agents: entries
      .map(entry => entry.agent)
      .filter(
        agent =>
          !localEmployeeIds ||
          (typeof (agent as { id?: unknown })?.id === 'string' &&
            localEmployeeIds.has((agent as { id: string }).id))
      ),
  });
}

export function resolveMcpCatalogToolIds(
  configured: unknown,
  alwaysEnabled: readonly string[],
  deployCanary: boolean
): string[] {
  if (deployCanary) {
    if (!Array.isArray(configured) || configured.length !== 1 || configured[0] !== 'p1_system') {
      throw new Error(
        'Deploy canary requires an explicitly supplied read-only system configuration'
      );
    }
    return ['p1_system'];
  }
  return [...new Set<string>([...(Array.isArray(configured) ? configured : []), ...alwaysEnabled])].filter(isAglitMcpTool);
}

export function assertDeployCanaryCall(
  toolId: string,
  args: Record<string, unknown>,
  expandedAction?: string
): void {
  if (
    toolId !== 'p1_system' ||
    args.action !== 'computer_metrics' ||
    (expandedAction !== undefined && expandedAction !== 'computer_metrics') ||
    typeof args.x_aglit_ai_tool_reason !== 'string' ||
    !args.x_aglit_ai_tool_reason.trim()
  ) {
    throw new Error('Deploy canary permits only a reasoned read-only computer metrics call');
  }
}
