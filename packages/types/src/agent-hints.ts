import managedMessageHints from './managed-message-hints.json';

export type AgentHintTrigger = 'periodic' | 'message_send';
export type AgentHintCondition = 'always' | 'pending_todos';

/** Persistent reminders delivered at a configured lifecycle trigger. */
export interface AgentHint {
  id: string;
  title: string;
  text: string;
  enabled: boolean;
  /** Legacy hints default to periodic tool-result delivery. */
  trigger?: AgentHintTrigger;
  /** Omitted conditions preserve existing delivery behavior. */
  condition?: AgentHintCondition;
}

/** Conditions are deliberately limited to these built-in checks. */
export function matchesAgentHintCondition(hint: AgentHint, hasUnresolvedTodos: boolean): boolean {
  return hint.condition === undefined || hint.condition === 'always' ||
    (hint.condition === 'pending_todos' && hasUnresolvedTodos);
}

export const LIVE_STREAM_THUMBNAIL_GUIDANCE =
  'Before handing off a browser tab or app window, reuse the focusable thumbnail from native automation. If the tool did not return one, view the exact target with action="capture" and its bound target_variable in p1_browser_use (Chrome) or p1_computer_use (native apps, including Safari). Keep the target open for the handoff. Only direct the user to the thumbnail when the tool has returned a focusable stream with a preview.';

export const DEFAULT_AGENT_HINTS: readonly AgentHint[] = [
  {
    id: 'todo-progress', title: 'Finish verified todos', enabled: true,
    text: 'Todo reminder: When verified work finishes, explicitly call p1_todo with action="mark_done", completionSummary and matching inspected proof. Before your final reply, mark every verified finished todo done. Leave blocked or unverified work open.',
  },
  {
    id: 'proof-quality', title: 'Inspect useful proof', enabled: true,
    text: 'Proof reminder: For UI or visible bug fixes, exercise the original failing case in the tested app and capture the actual changed component and resulting state. Inspect the exact screenshot or short recording at about 390px wide; fix poor design or framing and recapture. Source files, diffs and PR receipts do not prove a UI fix. Caption the tested environment, action and observed result. Nonvisual bugs need actual reproducer/regression output. Files remain appropriate for reading/review. Attach that inspected evidence, then explicitly mark the todo done.',
  },
  {
    id: 'proactive-recovery', title: 'Repair blockers and continue', enabled: true,
    text: 'Recovery reminder: If a tool, service or test environment breaks during authorized work, diagnose the actual failure and repair it through supported routes, or delegate a bounded repair through the task system to a capable available employee. Preserve the original task, ownership, active work and approvals. Verify the failed flow after recovery, then continue the original task through its acceptance checks; do not stop at a blocker report or treat the repair as the final deliverable. Continue independent authorized work while recovery is pending. Ask for input only when a concrete decision, approval or human-only action remains; retain unfinished work and resume after it is resolved.',
  },
  {
    id: 'live-stream-thumbnail', title: 'Show a focusable stream thumbnail', enabled: true,
    text: LIVE_STREAM_THUMBNAIL_GUIDANCE,
  },
  {
    id: 'follow-up-suggestions', title: 'Refresh follow-up suggestions', enabled: true, trigger: 'periodic',
    text: 'Before your final reply, use p1_system action="set_follow_up_suggestions" for next steps that advance the user’s requested outcome. Pass an empty list when there are none. Handle routine task-owned housekeeping yourself. Only suggest cleanup when the user requested it. Do not create a todo for this reminder.',
  },
  {
    id: 'autonomous-computer-control', title: 'Handle authorized computer work independently', enabled: true, trigger: 'periodic',
    text: 'Remember that you have full computer control. NEVER ask the user for anything that you can do including logging into accounts or controlling other AI employee devices. You MUST do everything and only ask the user if you are absolutely blocked. Use only authorized accounts, devices, and actions, and honor required approvals.',
  },
  ...managedMessageHints as AgentHint[],
];

/** Managed hints are code-owned; legacy overrides cannot replace or disable them. */
export function resolveAgentHints(overrides: readonly AgentHint[] = []): AgentHint[] {
  return [
    ...DEFAULT_AGENT_HINTS.map(hint => ({ ...hint, trigger: hint.trigger ?? 'periodic' as const })),
    ...overrides.filter(hint => !DEFAULT_AGENT_HINTS.some(value => value.id === hint.id)).map(hint => ({ ...hint })),
  ];
}

export function validateAgentHints(value: unknown): asserts value is AgentHint[] {
  if (!Array.isArray(value) || value.length > 50) throw Error('Hints must be a list of at most 50 reminders.');
  const ids = new Set<string>();
  for (const hint of value) {
    if (!hint || typeof hint !== 'object' || Object.keys(hint).some(key => !['id', 'title', 'text', 'enabled', 'trigger', 'condition'].includes(key)) ||
      typeof hint.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(hint.id) || ids.has(hint.id) ||
      typeof hint.title !== 'string' || !hint.title.trim() || hint.title.length > 120 ||
      typeof hint.text !== 'string' || !hint.text.trim() || hint.text.length > 10000 || typeof hint.enabled !== 'boolean' ||
      (hint.trigger !== undefined && !['periodic', 'message_send'].includes(hint.trigger)) ||
      (hint.condition !== undefined && !['always', 'pending_todos'].includes(hint.condition))) {
      throw Error('Each hint needs a unique ID, a title, reminder text and an enabled setting.');
    }
    const managed = DEFAULT_AGENT_HINTS.find(value => value.id === hint.id);
    if (managed && (hint.title !== managed.title || hint.text !== managed.text || hint.enabled !== managed.enabled ||
      (hint.trigger ?? 'periodic') !== (managed.trigger ?? 'periodic') ||
      (hint.condition ?? 'always') !== (managed.condition ?? 'always'))) {
      throw Error('Managed hints are read-only. Add a custom hint for your own guidance.');
    }
    ids.add(hint.id);
  }
}
