export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type CodexServiceTier = 'fast' | 'flex';

export type CodexDefaultSettings = {
  reasoningEffort: CodexReasoningEffort;
  serviceTier: CodexServiceTier | null;
};

export const normalizeCodexReasoningEffort = (raw?: string | null): CodexReasoningEffort => {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh') {
    return value;
  }
  return 'medium';
};

export const normalizeCodexServiceTier = (raw?: string | null): CodexServiceTier | null => {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'fast' || value === 'flex') {
    return value;
  }
  return null;
};

export const resolveCodexDefaultSettings = (env?: {
  AGLIT_CODEX_REASONING_EFFORT?: string | null;
  AGLIT_CODEX_SERVICE_TIER?: string | null;
}): CodexDefaultSettings => ({
  reasoningEffort: normalizeCodexReasoningEffort(env?.AGLIT_CODEX_REASONING_EFFORT),
  serviceTier: normalizeCodexServiceTier(env?.AGLIT_CODEX_SERVICE_TIER),
});
