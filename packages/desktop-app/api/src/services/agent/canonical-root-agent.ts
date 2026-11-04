import type { AgentConfig } from '@aglit-ai/types';

/** Saved settings are authoritative; a default supplies only missing fields. */
export const resolveCanonicalRootAgent = (
  packaged: AgentConfig,
  saved?: AgentConfig | null
): AgentConfig => ({
  ...packaged,
  ...saved,
  id: packaged.id,
  deletedAt: packaged.deletedAt,
});
