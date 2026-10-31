export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type CodexDefaultSettings = {
  reasoningEffort: CodexReasoningEffort;
  serviceTier: 'fast';
};
export function normalizeCodexReasoningEffort(raw?: string | null): CodexReasoningEffort;
export function resolveCodexDefaultSettings(env?: {
  AGLIT_CODEX_REASONING_EFFORT?: string | null;
}): CodexDefaultSettings;
