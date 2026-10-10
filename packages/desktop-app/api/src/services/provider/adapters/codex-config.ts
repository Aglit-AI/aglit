export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';

export type CodexDefaultSettings = {
  reasoningEffort: CodexReasoningEffort;
  serviceTier: 'fast';
};

export const normalizeCodexReasoningEffort = (raw?: string | null): CodexReasoningEffort => {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh') {
    return value;
  }
  return 'medium';
};

export const resolveCodexDefaultSettings = (env?: {
  AGLIT_CODEX_REASONING_EFFORT?: string | null;
}): CodexDefaultSettings => ({
  reasoningEffort: normalizeCodexReasoningEffort(env?.AGLIT_CODEX_REASONING_EFFORT),
  serviceTier: 'fast',
});
