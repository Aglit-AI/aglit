export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type CodexServiceTier = 'fast' | 'flex';

export const CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS =
  'Subagent handoff policy: always spawn subagents without inherited conversation context. ' +
  'With the current spawn API, explicitly set fork_turns="none". With the legacy API, ' +
  'explicitly set fork_context=false. Never use fork_turns="all" or fork_context=true, and ' +
  'never omit the context option. Put all required context in a short, self-contained, bounded ' +
  'handoff message. Do not spawn agents merely to monitor quota. Close each subagent after its ' +
  'bounded task is complete.';

export const CODEX_SUBAGENT_MAX_THREADS = 3;
export const CODEX_SUBAGENT_MAX_DEPTH = 1;

export type CodexDefaultSettings = {
  reasoningEffort: CodexReasoningEffort;
  serviceTier: CodexServiceTier | null;
};

export const normalizeCodexReasoningEffort = (raw?: string | null): CodexReasoningEffort => {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'low' || value === 'medium' || value === 'high' || value === 'xhigh') {
    return value;
  }
  return 'high';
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
