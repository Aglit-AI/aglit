type WakeWordAgentLike = {
  name?: string | null;
  wakeWords?: string[] | null;
};

/**
 * Resolve wake words for summon routing.
 * Only explicitly configured wake words are used.
 * No fallback wake words are derived from agent names.
 */
export const getAgentWakeWords = (agent: WakeWordAgentLike): string[] => {
  const configured = Array.isArray(agent.wakeWords) ? agent.wakeWords : [];
  return configured
    .filter((word): word is string => typeof word === 'string')
    .map(word => word.trim())
    .filter(Boolean);
};
