import type { AgentConfig } from '@aglit-ai/types';

/** Code owns the root base; persistence supplies operational and user settings only. */
export const resolveCanonicalRootAgent = (
  packaged: AgentConfig,
  saved?: AgentConfig | null
): AgentConfig => ({
  ...packaged,
  ...saved,
  id: packaged.id,
  baseAgentId: packaged.baseAgentId,
  systemPrompt: packaged.systemPrompt,
  extendedSystemPrompt: packaged.extendedSystemPrompt,
  toolIds: packaged.toolIds ? [...packaged.toolIds] : undefined,
  toolIdToAgentSpecificToolContext: Object.fromEntries(
    Object.entries(packaged.toolIdToAgentSpecificToolContext || {}).map(([id, context]) => [
      id,
      { ...context },
    ])
  ),
  version: packaged.version,
  deletedAt: packaged.deletedAt,
});
