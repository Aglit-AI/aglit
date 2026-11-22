import type { CallToolResult } from '@aglit-ai/types';
import { DEFAULT_AGENT_HINTS, resolveAgentHints, matchesAgentHintCondition, type AgentHint } from '@aglit-ai/types';

const REMINDER_PROBABILITY = 0.2;

export const TODO_PROGRESS_HINT = DEFAULT_AGENT_HINTS[0].text;

export const PROOF_QUALITY_HINT = DEFAULT_AGENT_HINTS[1].text;

export const isTodoCompletionCheckpoint = (toolId: string, action?: string): boolean =>
  toolId === 'p1_todo' && ['add', 'view', 'mark_done'].includes(action ?? '');

/** Occasional reminders during work; completion checkpoints request both explicitly. */
export const appendTodoProgressHint = (
  existingHint: unknown,
  todoRandomValue = Math.random(),
  proofRandomValue = Math.random()
): string | undefined => {
  const existing = typeof existingHint === 'string' ? existingHint.trim() : '';
  const hints = [existing];
  if (todoRandomValue < REMINDER_PROBABILITY && !existing.includes(TODO_PROGRESS_HINT)) {
    hints.push(TODO_PROGRESS_HINT);
  }
  if (proofRandomValue < REMINDER_PROBABILITY && !existing.includes(PROOF_QUALITY_HINT)) {
    hints.push(PROOF_QUALITY_HINT);
  }
  return hints.filter(Boolean).join('\n\n') || undefined;
};

export const attachTodoProgressHints = (
  result: CallToolResult,
  options: { toolId: string; action?: string; hasUnresolvedTodos: boolean; hints?: AgentHint[]; includeAutonomyHint?: boolean },
  todoRandomValue = Math.random(),
  proofRandomValue = Math.random()
): CallToolResult => {
  const checkpoint = isTodoCompletionCheckpoint(options.toolId, options.action);
  const selected = resolveAgentHints(options.hints).filter((hint, index) => {
    if (!hint.enabled || hint.trigger === 'message_send' ||
      !matchesAgentHintCondition(hint, options.hasUnresolvedTodos)) return false;
    if (hint.id === 'autonomous-computer-control') return options.includeAutonomyHint === true;
    if (hint.id === 'live-stream-thumbnail') {
      const hasFocusableThumbnail = result.structuredContent?.focusSupported === true &&
        typeof result.structuredContent.imageAssetUri === 'string';
      return !result.isError &&
        (options.toolId === 'p1_computer_use' || options.toolId === 'p1_browser_use') &&
        options.action === 'execute' &&
        !hasFocusableThumbnail;
    }
    if (hint.id === 'follow-up-suggestions') {
      return !(options.toolId === 'p1_system' && options.action === 'set_follow_up_suggestions') &&
        Math.random() < REMINDER_PROBABILITY;
    }
    const builtin = DEFAULT_AGENT_HINTS.some(value => value.id === hint.id);
    if (builtin && !checkpoint && !options.hasUnresolvedTodos) return false;
    return checkpoint || (index === 0 ? todoRandomValue : index === 1 ? proofRandomValue : Math.random()) < REMINDER_PROBABILITY;
  });
  if (!selected.length) return result;
  const existing = typeof result._meta?.x_aglit_ai_hint === 'string' ? result._meta.x_aglit_ai_hint : '';
  return { ...result, _meta: { ...result._meta,
    x_aglit_ai_hint: [existing, ...selected.map(hint => hint.text).filter(text => !existing.includes(text))].filter(Boolean).join('\n\n'),
    x_aglit_agent_hints: selected,
  } };
};
