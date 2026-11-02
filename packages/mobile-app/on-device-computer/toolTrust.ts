export { TOOL_TRUST_INSTRUCTIONS as MOBILE_TOOL_TRUST_INSTRUCTIONS, formatUntrustedToolData as formatMobileToolData } from '@aglit-ai/runtime-api/provider/prompt';

/** Mobile tool permissions are code-owned. Page text and model flags grant no authority. */
export const MOBILE_TOOL_APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

// Navigating the owned browser and arranging its windows do not submit page
// interactions. Click/type, external links, and commands retain confirmation.
export function mobileToolApprovalPolicy(action: string): 'auto_execute' | 'approval_required' {
  if (['files_list', 'files_read', 'files_write', 'files_edit', 'files_pick', 'photos_pick', 'photos_save', 'browser_inspect', 'browser_tabs_list', 'browser_navigate', 'browser_tab_open', 'browser_tab_select', 'browser_back', 'window_control'].includes(action)) return 'auto_execute';
  return 'approval_required';
}

/** Snapshot the validated flat tool input so approval and execution use identical bytes. */
export async function executeApprovedMobileTool<T extends { action: string }, R>(
  input: T,
  signal: AbortSignal,
  requestApproval: (input: Readonly<T>, signal: AbortSignal) => Promise<() => boolean>,
  execute: (input: T, signal: AbortSignal) => Promise<R>
): Promise<R> {
  const snapshot = Object.freeze(JSON.parse(JSON.stringify(input))) as T;
  if (signal.aborted) throw new Error('Stopped');
  if (mobileToolApprovalPolicy(snapshot.action) === 'approval_required') {
    const consumeApproval = await requestApproval(snapshot, signal);
    if (!consumeApproval()) throw new Error('Mobile action was not approved');
  }
  if (signal.aborted) throw new Error('Stopped');
  return execute(snapshot, signal);
}
