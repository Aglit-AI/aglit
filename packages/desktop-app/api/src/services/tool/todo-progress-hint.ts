import type { CallToolResult } from '@aglit-ai/types';
import { DEFAULT_AGENT_HINTS, resolveAgentHints, matchesAgentHintCondition, type AgentHint } from '@aglit-ai/types';

import type { SessionHint } from './session-hints';

const REMINDER_PROBABILITY = 0.2;
/**
 * A delivered reminder stays in the model's context and is resent on every later call,
 * so the same reminder is not delivered again within this many tool calls of one chat.
 */
export const HINT_REPEAT_COOLDOWN_CALLS = 20;
const hintDeliveries = new Map<string, { calls: number; last: Map<string, number> }>();

/** Counts this tool call for the chat and drops hints delivered within the cooldown. */
const withinCooldown = (sessionKey: string | undefined) => {
  if (!sessionKey) return { skip: (_id: string) => false, record: (_ids: string[]) => undefined };
  const state = hintDeliveries.get(sessionKey) ?? { calls: 0, last: new Map<string, number>() };
  hintDeliveries.delete(sessionKey);
  hintDeliveries.set(sessionKey, state);
  if (hintDeliveries.size > 1024) {
    const oldest = hintDeliveries.keys().next();
    if (!oldest.done) hintDeliveries.delete(oldest.value);
  }
  state.calls += 1;
  return {
    skip: (id: string) => {
      const last = state.last.get(id);
      return last !== undefined && state.calls - last < HINT_REPEAT_COOLDOWN_CALLS;
    },
    record: (ids: string[]) => { for (const id of ids) state.last.set(id, state.calls); },
  };
};

export const resetHintCooldownsForTest = (): void => hintDeliveries.clear();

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
  options: {
    toolId: string; action?: string; hasUnresolvedTodos: boolean; hints?: AgentHint[]; includeAutonomyHint?: boolean;
    /** Chat identity for the repeat cooldown; omitted keeps per-call behavior. */
    sessionKey?: string;
    sessionHints?: SessionHint[];
  },
  todoRandomValue = Math.random(),
  proofRandomValue = Math.random()
): CallToolResult => {
  const checkpoint = isTodoCompletionCheckpoint(options.toolId, options.action);
  const cooldown = withinCooldown(options.sessionKey);
  const selected = resolveAgentHints(options.hints).filter((hint, index) => {
    if (!hint.enabled || hint.trigger === 'message_send' ||
      !matchesAgentHintCondition(hint, options.hasUnresolvedTodos) || cooldown.skip(hint.id)) return false;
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
  cooldown.record(selected.map(hint => hint.id));
  options.sessionHints?.forEach(({text}, index) => {
    selected.push({id:'session:' + index, title:'Assignment check', text, enabled:true, trigger:'periodic'});
  });
  if (!selected.length) return result;
  const existing = typeof result._meta?.x_aglit_ai_hint === 'string' ? result._meta.x_aglit_ai_hint : '';
  return { ...result, _meta: { ...result._meta,
    x_aglit_ai_hint: [existing, ...selected.map(hint => hint.text).filter(text => !existing.includes(text))].filter(Boolean).join('\n\n'),
    x_aglit_agent_hints: selected,
  } };
};
