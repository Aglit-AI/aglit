import { useQuery, useQueryClient } from '@tanstack/react-query';
import { hasNativeNotificationReview } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { customerHostChatDeviceMatches } from '../../api/customer-host-transport';
import { runtimeAPI } from '../../api/runtime-api';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { executeTool } from '../../hooks/useToolsAPI';
import { readChatForwardingTarget } from '../../utils/chatRouteSessionRead';
import { stripPastedTags } from '../chat/PastedContentInput';
import { resolveRuntimeChatConversation } from '../chat/dialog/runtimeChatResponse';
import { getChatCardBubbleClass, UserCard } from '../chat/text/ChatCard';
import { resolveMessageSenderLabel } from '../chat/text/messageAuthor';
import { ChatMessageSender, isDesktopRestartNotice, resolveMessageContentText, type AssistantChainMessage } from '../chat/text/TextMessageItem';
import { hasAttributionHeader, readableToolMessage } from '../chat/tool-previews/readable-tool-summary';
import type { ChatScope } from './ChatScreenStage';

import type { NotificationPreview } from '../approvalOversightModel';

type AskScope = ChatScope & NotificationPreview & { taskId?: string };
type HistoricalScope = ChatScope & { historyHandoffId: string };
type OriginScope = AskScope & { creation?: { taskId: string; before: number }; historyHandoffId?: string };
type ReadChat = typeof runtimeAPI.instance.getChat;
type TaskOrigin = ChatScope & { taskId: string };
type OriginalMessage = { text: string; sender: string; kind?: 'task-instructions' };
type RequestTurn = OriginalMessage & { timestamp: number; taskLaunch: boolean; launchOrigin?: TaskOrigin };
type ChatAsk = { message?: RequestTurn; taskId?: string; agentName?: string; forwarding?: ChatScope; predecessor?: HistoricalScope };
type TaskLineage = {
  id: string;
  createdAt?: string;
  creationOrigin?: Pick<ChatScope, 'employeeId' | 'sessionId'>;
  chatTarget?: ChatScope;
  chatSessionId?: string;
  sequence?: { tool?: { config?: { toolId?: string; employeeId?: string; arguments?: {
    action?: string; message?: string;
  } } } };
  reassignmentOrigin?: TaskOrigin;
  delegatedExecution?: {
    role: 'manager' | 'employee';
    taskId: string;
    employeeId: string;
    employeeDeviceId: string;
    managerEmployeeId: string;
    managerDeviceId: string;
    originSessionId: string;
  };
};

const createPromptIntro = 'You are being invoked via `p1_chat`. Answer the request below using the embedded attachments as context.';
const createPromptOutro = '\n\nRespond with the best possible answer referencing the attachments when helpful.';
const createPromptRequest = '\n\nUser Request:\n';

function readMessageText(raw: string) {
  const value = readableToolMessage(raw);
  if (!value.startsWith(createPromptIntro)) return value;
  const requestStart = value.indexOf(createPromptRequest, createPromptIntro.length);
  if (requestStart === -1 || !value.endsWith(createPromptOutro)) return '';
  const request = value.slice(requestStart + createPromptRequest.length, -createPromptOutro.length);
  const attachmentStart = request.search(/\n\nAttachments:\n\nAttachment 1: /);
  return readableToolMessage(attachmentStart < 0 ? request : request.slice(0, attachmentStart));
}

function readRequestTurn(message: AssistantChainMessage) {
  if (message.role !== 'user' || message.hidden || message.status === 'queued') return;
  const { source, sourceDetail, completionProofFollowUp } = message.metadata ?? {};
  if (completionProofFollowUp === true || source === 'agent_coordination' ||
      source === 'hidden_queued_user_message' || source === 'task_provider_recovery' ||
      source === 'native_user_input_pending' || source === 'pending_todo_automation' || source === 'task_lifecycle' ||
      source === 'tool_rejection_reason' || source === 'agent_tool_withdrawal' || source === 'user_tool_execution') return;
  const text = stripPastedTags(readMessageText(resolveMessageContentText(message.content))).trim();
  if (/^Hint:\s/.test(text) || isDesktopRestartNotice({ role: message.role, content: text })) return;
  const body = text || message.attachments?.map(attachment => attachment.name).filter(Boolean).join(', ');
  if (!body) return;
  const taskLaunch = source === 'p1_chat' && sourceDetail === 'background_task_execution';
  const origin = message.metadata?.author?.origin;
  const launchOrigin = taskLaunch && origin?.kind === 'task' && origin.taskId
    ? { ...origin, taskId: origin.taskId } : undefined;
  return {
    text: body.replace(/\s+/g, ' '),
    sender: taskLaunch ? 'Task automation' : resolveMessageSenderLabel({ message, isAssistantMessage: false }),
    timestamp: Date.parse(String(message.timestamp)),
    taskLaunch, launchOrigin,
  };
}

function sameChatScope(left: ChatScope, right: ChatScope) {
  return left.deviceId === right.deviceId && left.employeeId === right.employeeId && left.sessionId === right.sessionId;
}

async function readChatAsk(scope: OriginScope, signal: AbortSignal, getChat: ReadChat): Promise<ChatAsk> {
  const { deviceId, employeeId, sessionId, creation, historyHandoffId } = scope;
  let messageOffset = 0;
  let messageCursor: string | undefined;
  let firstTurn: ReturnType<typeof readRequestTurn>;
  let hasMultipleTurns = false;
  for (;;) {
    const response = await getChat(sessionId, employeeId, {
      includeMessages: true, includeToolExecutions: false, messageLimit: 50, messageOffset, messageCursor,
      historyHandoffId, compactHistory: historyHandoffId ? true : undefined,
    }, deviceId, { signal, revalidateAuthorization: true, notificationRead: true, timeoutMs: 10_000 });
    const conversation = resolveRuntimeChatConversation(response);
    if (response.success === false || !conversation?.sessionContext || conversation.id !== sessionId || conversation.employeeId !== employeeId ||
        !customerHostChatDeviceMatches(deviceId, conversation.sessionContext.deviceId, conversation.employeeId) ||
        (historyHandoffId && (conversation.sessionContext.historyHandoffId !== historyHandoffId ||
          conversation.sessionContext.deviceId !== deviceId))) {
      throw new Error('The original chat could not be verified.');
    }
    const { hasOlderMessages, nextMessageCursor, nextMessageOffset, totalMessages, taskId,
      taskReassignmentHistory } = conversation.sessionContext;
    const agentName = conversation.agentName?.trim();
    if (!creation && taskReassignmentHistory?.length) {
      let predecessor: HistoricalScope | undefined;
      for (let index = taskReassignmentHistory.length - 1; index >= 0; index--) {
        const move = taskReassignmentHistory[index];
        if (sameChatScope(move.destination, predecessor ?? scope)) {
          predecessor = { ...move.source, historyHandoffId: move.id };
        }
      }
      if (predecessor) return { agentName, taskId, predecessor };
    }
    const forwarding = readChatForwardingTarget(conversation, sessionId, scope);
    for (const message of conversation.messages) {
      const candidate = readRequestTurn(message);
      if (!candidate) continue;
      if (!creation) {
        firstTurn = candidate;
        break;
      }
      if (candidate.taskLaunch) continue;
      if (message.subtasks?.some(link => link.taskId === creation.taskId && link.parentSessionId === sessionId &&
          (!link.parentMessageId || link.parentMessageId === message.id))) return { message: candidate, agentName };
      if (candidate.timestamp > creation.before) continue;
      if (!Number.isFinite(candidate.timestamp) || firstTurn) hasMultipleTurns = true;
      else firstTurn = candidate;
    }
    const loadedOffset = nextMessageOffset ?? messageOffset + conversation.messages.length;
    const hasEarlierPage = hasOlderMessages ?? Boolean(nextMessageCursor ||
      (typeof totalMessages === 'number' && loadedOffset < totalMessages));
    if (!hasEarlierPage) return {
      message: hasMultipleTurns ? undefined : firstTurn, taskId, agentName,
      forwarding: forwarding?.employeeId ? { ...forwarding, employeeId: forwarding.employeeId } : undefined,
    };
    if (nextMessageCursor ? nextMessageCursor !== messageCursor : loadedOffset > messageOffset && !messageCursor) {
      messageCursor = nextMessageCursor ?? undefined;
      messageOffset = loadedOffset;
    } else {
      throw new Error('The original chat could not be loaded.');
    }
  }
}

async function readTaskLineage(scope: ChatScope, taskId: string, signal: AbortSignal): Promise<TaskLineage> {
  const result = await executeTool({
    toolName: 'p1_task', args: { action: 'get', taskId }, ...scope, persistExecution: false,
    signal: hasNativeNotificationReview() ? signal : AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    x_aglit_ai_tool_reason: 'Read the task’s original request link',
  });
  const task = result.data?.task as TaskLineage | undefined;
  if (!result.success || task?.id !== taskId) throw new Error('The original task could not be verified.');
  return task;
}

function readOriginScope(scope: ChatScope, task: TaskLineage): OriginScope | undefined {
  const taskId = task.id;
  const execution = task.delegatedExecution;
  const createdBefore = Date.parse(task.createdAt ?? '');
  if (execution?.taskId === taskId && execution.originSessionId &&
      execution.managerEmployeeId && execution.managerDeviceId) {
    const employeeExecution = execution.role === 'employee' &&
      execution.employeeId === scope.employeeId && execution.employeeDeviceId === scope.deviceId;
    const managerRecord = execution.role === 'manager' &&
      execution.managerEmployeeId === scope.employeeId && execution.managerDeviceId === scope.deviceId;
    if ((employeeExecution || managerRecord) && Number.isFinite(createdBefore)) return {
      deviceId: execution.managerDeviceId, employeeId: execution.managerEmployeeId, sessionId: execution.originSessionId,
      creation: { taskId, before: createdBefore },
    };
  }
  const canonical = task.chatTarget;
  if (canonical?.deviceId && canonical.employeeId && canonical.sessionId &&
      (canonical.deviceId !== scope.deviceId || canonical.employeeId !== scope.employeeId || canonical.sessionId !== scope.sessionId)) {
    return { ...canonical, taskId };
  }
  const creation = task.creationOrigin;
  if (creation?.employeeId && creation.sessionId && Number.isFinite(createdBefore)) {
    return { ...creation, deviceId: scope.deviceId, creation: { taskId, before: createdBefore } };
  }
}

function readScopedTaskInstructions(task: TaskLineage, scope: ChatScope): OriginalMessage | undefined {
  const tool = task.sequence?.tool?.config;
  if (!task.chatTarget || !sameChatScope(task.chatTarget, scope) || task.chatSessionId !== scope.sessionId ||
      task.creationOrigin || task.reassignmentOrigin || task.delegatedExecution ||
      tool?.toolId !== 'p1_chat' || tool.employeeId !== scope.employeeId ||
      tool.arguments?.action !== 'send_message' || typeof tool.arguments.message !== 'string') return;
  const text = stripPastedTags(readMessageText(tool.arguments.message)).trim().replace(/\s+/g, ' ');
  if (text && !hasAttributionHeader(text)) return { kind: 'task-instructions', sender: 'Task instructions', text };
}

export async function readOriginalAsk(scope: AskScope, signal: AbortSignal,
  getChat: ReadChat = (...args) => runtimeAPI.instance.getChat(...args)) {
  let unavailable = false;
  let agentName: string | undefined;
  const visited = new Set<string>();
  let current: OriginScope | undefined = scope;
  let taskId = scope.taskId;
  let reachedReassignmentOrigin = false;
  for (let hop = 0; current && hop < 5; hop++) {
    const key = JSON.stringify([current.deviceId, current.employeeId, current.sessionId, current.historyHandoffId, current.creation?.taskId]);
    if (visited.has(key)) break;
    visited.add(key);
    const chat: ChatAsk | undefined = await readChatAsk(current, signal, getChat).catch(() => {
      signal.throwIfAborted();
      unavailable = true;
      return undefined;
    });
    if (hop === 0) agentName = chat?.agentName;
    // Older peers can return a flattened or truncated attribution header.
    // Keep the original turn selected. Never use its prose to name a sender
    // or substitute a later follow-up for the original request.
    const unreadable = Boolean(chat?.message && hasAttributionHeader(chat.message.text));
    if (unreadable) unavailable = true;
    const message = unreadable ? undefined : chat?.message;
    if (current.creation) return { agentName, message, unavailable };
    taskId = current.taskId ?? chat?.taskId ?? taskId;
    if (chat?.predecessor) {
      current = chat.predecessor;
      reachedReassignmentOrigin = true;
      continue;
    }
    if (current.historyHandoffId) {
      return { agentName, message: message?.taskLaunch ? undefined : message, unavailable: unavailable || !message || message.taskLaunch };
    }
    let task: TaskLineage | undefined;
    if (taskId) {
      try {
        task = await readTaskLineage(current, taskId, signal);
      } catch {
        signal.throwIfAborted();
        unavailable = true;
      }
    }
    const origin = task?.reassignmentOrigin;
    if (origin && origin.taskId === taskId && origin.deviceId && origin.employeeId && origin.sessionId) {
      current = { ...origin, historyHandoffId: current.sessionId };
      reachedReassignmentOrigin = true;
      continue;
    }
    if (message && !message.taskLaunch && (task || !taskId)) {
      return { agentName, message, unavailable: false };
    }
    const inherited: OriginScope | undefined = task ? readOriginScope(current, task) : undefined;
    if (inherited) {
      current = inherited;
      continue;
    }
    if (!reachedReassignmentOrigin && chat?.forwarding) {
      current = chat.forwarding;
      continue;
    }
    // Older independently created tasks may have no parent chat. Their first
    // scoped scheduler delivery is the request, attributed to task automation.
    if (message?.taskLaunch) {
      const origin = message.launchOrigin;
      if (task && origin?.taskId === task.id && sameChatScope(origin, current) &&
          chat?.taskId === task.id && !task.creationOrigin && !task.delegatedExecution && !task.reassignmentOrigin)
        return { agentName, message, unavailable: false };
      unavailable = true;
    }
    if (!reachedReassignmentOrigin && task && (!chat || unreadable)) {
      // The authenticated task record can describe the assignment even while
      // the transcript is unavailable. Its instructions are editable.
      const instructions = readScopedTaskInstructions(task, current);
      if (instructions) return { agentName, message: instructions, unavailable: true };
    }
    break;
  }
  return { agentName, message: undefined, unavailable: unavailable || reachedReassignmentOrigin };
}

export function useNotificationOriginalAsk(scope: AskScope) {
  const { deviceId, employeeId, sessionId, taskId } = scope;
  const identity = useTaskQueryIdentity(deviceId);
  const client = useQueryClient();
  type Result = Awaited<ReturnType<typeof readOriginalAsk>> & { misses: number; retryDelay?: number };
  const text = identity.ready && scope.firstMessage && scope.requester
    ? stripPastedTags(readMessageText(scope.firstMessage)).trim().replace(/\s+/g, ' ') : '';
  const preview: Result | undefined = text && !hasAttributionHeader(text) && !isDesktopRestartNotice({ role: 'user', content: text }) && scope.requester
    ? { message: { text, sender: scope.requester }, agentName: scope.employeeName, unavailable: false, misses: 0 }
    : undefined;
  const query = useQuery<Result>({
    queryKey: ['notification-original-message', identity.key, deviceId, employeeId, sessionId, taskId],
    enabled: !preview && identity.ready && Boolean(deviceId && employeeId && sessionId),
    // Cross-device reads can time out while a peer or relay is cold. Keep an
    // unavailable result as data (agentName is still useful), but treat it as
    // stale and read again shortly instead of caching the failure for a minute.
    staleTime: query => query.state.data?.unavailable ? 0 : 60_000,
    refetchInterval: query => query.state.status === 'error' ? false : query.state.data?.retryDelay ?? false,
    retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal, queryKey }) => {
      const ask = await readOriginalAsk(scope, signal);
      // Keep a partial sender visible and describe the actual scheduled retry.
      // The third miss is terminal. A successful read resets the budget.
      const previous = client.getQueryData<Result>(queryKey);
      const misses = ask.unavailable && (!ask.message || ask.message.kind === 'task-instructions')
        ? (previous?.misses ?? 0) + 1 : 0;
      return { ...ask, misses, retryDelay: misses > 0 && misses < 3 ? 2_000 * misses : undefined };
    },
  });
  return preview ? { data: preview, isError: false, isPending: false, isFetching: false } : query;
}

export function NotificationOriginalAsk({ scope }: { scope: AskScope }) {
  const { data: ask, isError, isPending, isFetching } = useNotificationOriginalAsk(scope);
  if (!scope.deviceId || !scope.employeeId || !scope.sessionId) return null;
  const pending = isPending || isFetching || (!isError && Boolean(ask?.retryDelay));
  return <NotificationOriginalMessage message={ask?.message} unavailable={isError || ask?.unavailable} pending={pending} />;
}

export function NotificationOriginalMessage({ message, unavailable, pending }: {
  message?: OriginalMessage; unavailable?: boolean; pending?: boolean;
}) {
  if (!message) {
    const status = pending ? 'Loading original message…' : unavailable ? 'Could not load the original message.' : null;
    return status && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">{status}</p>;
  }
  return <UserCard data-notification-original-ask data-swipe-ignore aria-label={message.kind === 'task-instructions' ? 'Task instructions' : 'Original message'}
    className={getChatCardBubbleClass('user')}>
    <ChatMessageSender role="user" name={message.sender} />
    <p className="chat-message-user-text line-clamp-2 text-sm leading-relaxed">{message.text}</p>
  </UserCard>;
}
