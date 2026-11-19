/** Persistent reminders delivered to the agent alongside tool results. */
export interface AgentHint {
  id: string;
  title: string;
  text: string;
  enabled: boolean;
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
];

/** Missing overrides retain defaults; explicit disabled entries remain disabled. */
export function resolveAgentHints(overrides: readonly AgentHint[] = []): AgentHint[] {
  return [
    ...DEFAULT_AGENT_HINTS.map(hint => ({ ...hint, ...overrides.find(value => value.id === hint.id) })),
    ...overrides.filter(hint => !DEFAULT_AGENT_HINTS.some(value => value.id === hint.id)).map(hint => ({ ...hint })),
  ];
}

export function validateAgentHints(value: unknown): asserts value is AgentHint[] {
  if (!Array.isArray(value) || value.length > 50) throw Error('Hints must be a list of at most 50 reminders.');
  const ids = new Set<string>();
  for (const hint of value) {
    if (!hint || typeof hint !== 'object' || Object.keys(hint).some(key => !['id', 'title', 'text', 'enabled'].includes(key)) ||
      typeof hint.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(hint.id) || ids.has(hint.id) ||
      typeof hint.title !== 'string' || !hint.title.trim() || hint.title.length > 120 ||
      typeof hint.text !== 'string' || !hint.text.trim() || hint.text.length > 10000 || typeof hint.enabled !== 'boolean') {
      throw Error('Each hint needs a unique ID, a title, reminder text and an enabled setting.');
    }
    ids.add(hint.id);
  }
}
