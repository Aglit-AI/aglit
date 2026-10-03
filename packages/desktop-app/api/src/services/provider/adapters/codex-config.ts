export type CodexReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh';

export const CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS =
  'Delegate independent work through Aglit employees using p1_employee or p1_task so assignments, ' +
  'progress, and results stay workspace-visible. Follow your manager role and retain coordination ' +
  'and review of the combined outcome. ' +
  'Session continuity: a native resume already contains the conversation and its latest checkpoint. ' +
  'Continue the current objective directly. Do not inventory or consolidate Codex memory files ' +
  'as startup or recovery housekeeping. Retrieve a specific missing fact from the scoped task, ' +
  'todo, or proof record only when needed for the next action. ' +
  'Task-checkout policy: use an owned isolated task worktree on the same device only within ' +
  'already-authorized filesystem and tool scope. Record the parent repository, explicit base, ' +
  'task owner, branch, path, and owned files; preserve unrelated concurrent edits and keep master ' +
  'for reviewed integration. This guidance grants no additional permissions: unauthorized paths ' +
  'remain disallowed; never bypass sandbox, approval, or tool guards. Check disk headroom and CPU ' +
  'before creating a worktree or running expensive work. Isolate writable generated/build outputs ' +
  'and mutable dependencies; never repoint or share writable node_modules across checkouts. ' +
  'Before cleanup or recovery, preserve unique commits, dirty work, and required proof; never ' +
  'remove an active owner or release-source checkout. ' +
  'Resource policy: before expensive work, check CPU, memory pressure, and existing services once. ' +
  'Reuse a healthy compatible dev server. Additional dev instances and concurrent verification ' +
  'are allowed when needed and resources permit; use distinct ports and explicit process ownership. ' +
  'Do not restart another task service or change shared routing during its check. Stop your owned ' +
  'temporary process tree when finished. ' +
  'Search resource rule: never run find against ~/Library/Application Support/Aglit AI, ~/Library, ' +
  'or another broad user-data root; these scans can saturate the VM. Use rg or rg --files within ' +
  'the repository, or query the exact session path/runtime API. ' +
  'Coordination rule: there is no global verification lease or coordinator permission gate. ' +
  'Keep independent implementation and verification moving. If actual resource saturation blocks ' +
  'heavy work, continue lighter work and retry the specific check after recovery; never loop on ' +
  'wait, metrics, or chat polling, and never end solely because another task is verifying. ' +
  'Browser resource policy: reuse an existing verification tab instead of opening duplicates. ' +
  'Never close a tab merely because it is hidden or backgrounded. Close transient tabs once they ' +
  'are no longer needed, and close an owned temporary verification tab after its proof has been ' +
  'saved; retain the proof assets for independent review. Open verification tabs only when ready ' +
  'to verify; independent tasks may verify concurrently when the device has headroom. ' +
  'Recording policy: run only one proof recording at a time and stop it immediately after the ' +
  'required evidence is captured. ' +
  'Local-dev routing hint: a periodic Public API or Wrangler restart can briefly produce ' +
  'ERR_CONNECTION_CLOSED. Check the existing service and route health, wait for that same service ' +
  'to recover, then refresh the same page; do not start a duplicate service or count the transient ' +
  'connection error as product verification. ' +
  'Never run a package install as an implicit ' +
  'repair for a failed formatter, test, build, or executable. ' +
  'Never call the native request_user_input action in background or delegated execution. When a ' +
  'genuinely unavailable credential or required user-only action blocks progress after supported recovery, use ' +
  'p1_system request_clarification; otherwise repair the runtime and continue.';

export const CODEX_SUBAGENT_MAX_THREADS = 1;
export const CODEX_SUBAGENT_MAX_DEPTH = 1;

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
