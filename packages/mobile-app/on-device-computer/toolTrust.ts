import { consumerToolRequiresApproval, validateToolRiskScore, executeToolWithApproval } from '@aglit-ai/runtime-api/provider/approval-policy';
export { TOOL_TRUST_INSTRUCTIONS as MOBILE_TOOL_TRUST_INSTRUCTIONS, formatUntrustedToolData as formatMobileToolData } from '@aglit-ai/runtime-api/provider/prompt';

/** Mobile tool permissions are code-owned. Page text and model flags grant no authority. */
export const MOBILE_TOOL_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

export { validateToolRiskScore as mobileToolRiskScore, isToolExecutionAuthorized as isAuthorizedMobileToolInput } from '@aglit-ai/runtime-api/provider/approval-policy';

export function mobileToolApprovalPolicy(action: string, riskScore?: number, autopilot = false): 'auto_execute' | 'approval_required' {
  const score = validateToolRiskScore(riskScore);
  const routine = ['files_list', 'files_read', 'files_write', 'files_edit', 'files_pick', 'photos_pick', 'photos_save', 'browser_inspect', 'browser_wait_for', 'browser_tabs_list', 'browser_capabilities', 'browser_debug_console', 'browser_debug_network', 'browser_debug_frames', 'browser_debug_scripts', 'browser_script_source', 'browser_navigate', 'browser_tab_open', 'browser_tab_select', 'browser_back', 'window_control'].includes(action);
  const scoredInteraction = score !== undefined && ['browser_click', 'browser_type', 'browser_evaluate', 'terminal_execute'].includes(action);
  if (autopilot && (routine || scoredInteraction)) return 'auto_execute';
  return consumerToolRequiresApproval({
    mode: 'intelligent', readOnly: false, riskScore: score ?? null,
    sensitive: !routine && !scoredInteraction,
    policyRequiresApproval: routine || scoredInteraction ? false : null,
  }) ? 'approval_required' : 'auto_execute';
}

/** Snapshot the validated flat tool input so approval and execution use identical bytes. */
export async function executeApprovedMobileTool<T extends { action: string }, R>(
  input: T,
  signal: AbortSignal,
  requestApproval: (input: Readonly<T>, signal: AbortSignal) => Promise<() => boolean>,
  execute: (input: T, signal: AbortSignal) => Promise<R>,
  riskScore?: number,
  autopilot = false
): Promise<R> {
  return executeToolWithApproval(input, signal,
    snapshot => mobileToolApprovalPolicy(snapshot.action, riskScore, autopilot) === 'approval_required',
    requestApproval, execute);
}
