import type { AgentConfig } from '@aglit-ai/types';

/** Saved profile text overrides defaults; tool permissions remain code-owned. */
export const resolveCanonicalRootAgent = (
  packaged: AgentConfig,
  saved?: AgentConfig | null
): AgentConfig => ({
  ...packaged,
  ...saved,
  id: packaged.id,
  systemPrompt: saved?.systemPrompt ?? packaged.systemPrompt,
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
