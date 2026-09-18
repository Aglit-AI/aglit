import type { AgentConfig, ToolId } from '@aglit-ai/types';

/** An explicit list, including [], replaces the base; omission inherits it. */
export const resolveInheritedAgentTools = (
  base: Pick<AgentConfig, 'toolIds' | 'toolIdToAgentSpecificToolContext'>,
  child: Pick<AgentConfig, 'toolIds' | 'toolIdToAgentSpecificToolContext'>
): Pick<AgentConfig, 'toolIds' | 'toolIdToAgentSpecificToolContext'> => {
  const toolIds = Array.from(
    new Set<ToolId>(Array.isArray(child.toolIds) ? child.toolIds : base.toolIds || [])
  );
  const allowed = new Set<string>(toolIds);
  const context: AgentConfig['toolIdToAgentSpecificToolContext'] = {};
  for (const [id, value] of Object.entries(base.toolIdToAgentSpecificToolContext || {})) {
    if (id === '__default__' || allowed.has(id)) context[id] = { ...value };
  }
  for (const [id, value] of Object.entries(child.toolIdToAgentSpecificToolContext || {})) {
    if (id === '__default__' || allowed.has(id)) context[id] = { ...context[id], ...value };
  }
  return { toolIds, toolIdToAgentSpecificToolContext: context };
};
