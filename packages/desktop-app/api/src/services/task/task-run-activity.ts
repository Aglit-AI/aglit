import type { P1TaskGetRunOutput, SessionConversation } from '@aglit-ai/types';
import type { ChatHistoryService } from '../chat/chat-history-service';
import { sanitizeToolResponseForStorage } from '@aglit-ai/runtime-api/node/conversations/sanitize-tool-response';

type Activity = NonNullable<P1TaskGetRunOutput['activity']>;
const LIMIT = 5;
const TEXT_LIMIT = 1200;
const text = (value: unknown): string =>
  typeof value === 'string' ? sanitizeToolResponseForStorage(value).slice(0, TEXT_LIMIT) : '';
const timestamp = (value: unknown): string | null => {
  if (!(value instanceof Date) && typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

/** Caller must authorize the exact task/run before invoking this reader.
 * Session identity comes only from that persisted run, never from caller-supplied lookup hints.
 */
export async function readTaskRunActivity(input: {
  taskId: string;
  employeeId: string | null | undefined;
  sessionId: string | null | undefined;
  startedAt: string;
  finishedAt?: string | null;
  waitReason?: string | null;
  history: Pick<ChatHistoryService, 'getConversationById'>;
  hasProviderOwner: (sessionId: string) => boolean;
}): Promise<Activity> {
  const observed_at = new Date().toISOString();
  const unavailable = (reason: string): Activity => ({
    status: 'unavailable',
    observed_at,
    reason,
    messages: [],
    tools: [],
  });
  const { taskId, employeeId, sessionId } = input;
  if (!employeeId || !sessionId) {
    return unavailable('This run has no persisted agent and chat-session binding.');
  }

  let conversation: SessionConversation | null;
  try {
    conversation = await input.history.getConversationById(sessionId, employeeId, {
      includeMessages: true,
      includeToolExecutions: true,
      includeFullToolData: false,
      messageLimit: LIMIT,
      messageOffset: 0,
      toolExecutionLimit: LIMIT,
      toolExecutionOffset: 0,
    });
  } catch {
    return unavailable(
      'The bound session history could not be read. Recover that session reader and retry this run.'
    );
  }
  // The legacy history resolver can correct an agent lookup hint. That behavior is not
  // authorization: never expose a corrected owner or a different task through this contract.
  if (
    !conversation ||
    conversation.id !== sessionId ||
    conversation.employeeId !== employeeId ||
    conversation.sessionContext.taskId !== taskId
  ) {
    return unavailable(
      'The persisted run and session ownership do not match. Reconcile the original binding before retrying.'
    );
  }

  const start = Date.parse(input.startedAt);
  const end = input.finishedAt ? Date.parse(input.finishedAt) : Infinity;
  if (!Number.isFinite(start) || (input.finishedAt && !Number.isFinite(end))) {
    return unavailable('This run has invalid persisted timestamps.');
  }
  const withinRun = (value: unknown): boolean => {
    const iso = timestamp(value);
    return iso !== null && Date.parse(iso) >= start && Date.parse(iso) <= end;
  };
  const messages: Activity['messages'] = conversation.messages
    .filter(
      message =>
        !message.hidden &&
        (message.role === 'user' || message.role === 'assistant') &&
        (!message.sessionId || message.sessionId === sessionId) &&
        withinRun(message.timestamp)
    )
    .slice(-LIMIT)
    .map(message => ({
      role: message.role as 'user' | 'assistant',
      text: text(message.content),
      timestamp: timestamp(message.timestamp)!,
      ...(message.status ? { delivery_status: message.status } : {}),
    }));
  const tools: Activity['tools'] = conversation.toolExecutions
    .filter(tool => withinRun(tool.timestamp))
    .slice(-LIMIT)
    .map(tool => {
      const presentation = tool.presentation;
      // Exclude arguments and full payloads; visible result text may include artifact paths.
      const summary =
        typeof tool.result === 'string'
          ? tool.result
          : Array.isArray(tool.result?.content)
            ? tool.result.content.find(
                (item: { type?: string; text?: unknown }) =>
                  item?.type === 'text' && typeof item.text === 'string'
              )?.text
            : undefined;
      return {
        execution_id: tool.id,
        tool_name: tool.toolName,
        timestamp: timestamp(tool.timestamp)!,
        is_error: tool.isError,
        ...(summary ? { summary: text(summary) } : {}),
        ...(presentation?.displayName ? { display_name: text(presentation.displayName) } : {}),
        ...(presentation?.actionLabel ? { action_label: text(presentation.actionLabel) } : {}),
        ...(tool.metadata?.toolReason ? { tool_reason: text(tool.metadata.toolReason) } : {}),
        ...(tool.approvalStatus ? { approval_status: tool.approvalStatus } : {}),
      };
    });
  const dates = [...messages, ...tools].map(item => item.timestamp).sort();
  const result: Activity = {
    status: 'available',
    observed_at,
    session_id: sessionId,
    provider_owner_present: input.hasProviderOwner(sessionId),
    last_activity_at: dates.at(-1) ?? null,
    messages,
    tools,
  };
  // Finished runs retain their historical activity but must not borrow current session blockers.
  if (!input.finishedAt) {
    const paused = conversation.pausedAction;
    if (
      paused?.status === 'pending' &&
      paused.employeeId === employeeId &&
      (!paused.sessionId || paused.sessionId === sessionId)
    ) {
      result.blocker = {
        kind: paused.type === 'manual' ? 'input' : 'approval',
        message: text(
          paused.message ||
            paused.approvalRequest ||
            paused.tool?.metadata?.toolReason ||
            'A pending action requires a response in this task chat.'
        ),
      };
    } else if (conversation.sessionContext.awaitingUserMessage === true) {
      result.blocker = {
        kind: 'input',
        message:
          messages.filter(message => message.role === 'assistant').at(-1)?.text ||
          'The session is waiting for a user response in this task chat.',
      };
    } else if (input.waitReason) {
      result.blocker = { kind: 'execution', message: text(input.waitReason) };
    }
  }
  return result;
}
