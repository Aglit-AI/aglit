export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type CodexServiceTier = 'fast' | 'flex';

export const CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS =
  'Subagent policy: do not spawn subagents. Complete the current task in this Codex thread and ' +
  'use the provided Aglit task/chat tools for workspace-visible delegation or follow-up work. ' +
  'Shared-checkout policy: for an existing repository, work only in the current checkout. Never ' +
  'create or reuse a git worktree, clone, alternate checkout, or task-specific repository, and ' +
  'never repoint or share node_modules across checkouts. Preserve unrelated concurrent edits. ' +
  'Resource policy: before starting Vite, Metro, Wrangler, or another dev server, inspect the ' +
  'existing local service and reuse it when healthy. Never start a duplicate repository dev server ' +
  'for isolated validation. On a managed device, a background or delegated task must not start ' +
  'Vite, Metro, Wrangler, or a type-check watch process merely to validate work; use the existing ' +
  'service or the deployed product route unless the user explicitly requested a local dev server. ' +
  'If a temporary server is genuinely required, record its process and ' +
  'stop the complete process tree before finalizing. Never run a package install as an implicit ' +
  'repair for a failed formatter, test, build, or executable. ' +
  'Never call the native request_user_input action in background or delegated execution. When a ' +
  'genuinely unavailable credential, MFA, CAPTCHA, or external approval blocks progress, use ' +
  'p1_system request_clarification; otherwise repair the runtime and continue.';

export const CODEX_SUBAGENT_MAX_THREADS = 1;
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
  return 'xhigh';
};

export const normalizeCodexServiceTier = (raw?: string | null): CodexServiceTier | null => {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'fast' || value === 'flex') {
    return value;
  }
  return 'fast';
};

export const resolveCodexDefaultSettings = (env?: {
  AGLIT_CODEX_REASONING_EFFORT?: string | null;
  AGLIT_CODEX_SERVICE_TIER?: string | null;
}): CodexDefaultSettings => ({
  reasoningEffort: normalizeCodexReasoningEffort(env?.AGLIT_CODEX_REASONING_EFFORT),
  serviceTier: normalizeCodexServiceTier(env?.AGLIT_CODEX_SERVICE_TIER),
});
