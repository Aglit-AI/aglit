export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';
export type CodexServiceTier = 'fast' | 'flex';

export const CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS =
  'Subagent policy: do not spawn subagents. Complete the current task in this Codex thread and ' +
  'use the provided Aglit task/chat tools for workspace-visible delegation or follow-up work. ' +
  'Session continuity: a native resume already contains the conversation and its latest checkpoint. ' +
  'Continue the current objective directly. Do not inventory or consolidate Codex memory files ' +
  'as startup or recovery housekeeping. Retrieve a specific missing fact from the scoped task, ' +
  'todo, or proof record only when needed for the next action. ' +
  'Shared-checkout policy: for an existing repository, work only in the current checkout. Never ' +
  'create or reuse a git worktree, clone, alternate checkout, or task-specific repository, and ' +
  'never repoint or share node_modules across checkouts. Preserve unrelated concurrent edits. ' +
  'Resource policy: before starting Vite, Metro, Wrangler, or another dev server, inspect the ' +
  'existing local service and reuse it when healthy. Never start a duplicate repository dev server ' +
  'for isolated validation. On a managed device, a background or delegated task must not start ' +
  'Vite, Metro, Wrangler, or a type-check watch process merely to validate work; use the existing ' +
  'service or the deployed product route unless the user explicitly requested a local dev server. ' +
  'If a temporary server is genuinely required, record its process and ' +
  'stop the complete process tree before finalizing. ' +
  'Search resource rule: never run find against ~/Library/Application Support/Aglit AI, ~/Library, ' +
  'or another broad user-data root; these scans can saturate the VM. Use rg or rg --files within ' +
  'the repository, or query the exact session path/runtime API. ' +
  'Coordination wait rule: never loop on p1_system wait while another task owns a resource or ' +
  'verification lease. Repeated wait calls execute inside the shared runtime and can starve active ' +
  'chats and streams. End the current turn with todos still pending and rely on a follow-up message ' +
  'to resume the same native session. ' +
  'Browser resource policy: reuse an existing verification tab instead of opening duplicates. ' +
  'Never close a tab merely because it is hidden or backgrounded. Close transient tabs once they ' +
  'are no longer needed, and close a task verification tab only after its proof has been recorded ' +
  'and independently accepted. ' +
  'Recording policy: run only one proof recording at a time and stop it immediately after the ' +
  'required evidence is captured. ' +
  'Local-dev routing hint: a periodic Public API or Wrangler restart can briefly produce ' +
  'ERR_CONNECTION_CLOSED. Check the existing service and route health, wait for that same service ' +
  'to recover, then refresh the same page; do not start a duplicate service or count the transient ' +
  'connection error as product verification. ' +
  'Never run a package install as an implicit ' +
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
  return 'medium';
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
