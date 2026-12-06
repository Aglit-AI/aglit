import { useQuery } from '@tanstack/react-query';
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
import type { ChatScope } from './ChatScreenStage';

type AskScope = ChatScope & { taskId?: string };
type OriginScope = AskScope & { creation?: { taskId: string; before: number } };
type TaskOrigin = ChatScope & { taskId: string };
type OriginalMessage = { text: string; sender: string };
type ChatAsk = { message?: OriginalMessage; taskId?: string; agentName?: string; forwarding?: ChatScope };
type TaskLineage = {
  id: string;
  createdAt?: string;
  creationOrigin?: Pick<ChatScope, 'employeeId' | 'sessionId'>;
  chatTarget?: ChatScope;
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

function readMessageText(value: string) {
  if (!value.startsWith(createPromptIntro)) return value;
  const requestStart = value.indexOf(createPromptRequest, createPromptIntro.length);
  if (requestStart === -1 || !value.endsWith(createPromptOutro)) return '';
  const request = value.slice(requestStart + createPromptRequest.length, -createPromptOutro.length);
  const attachmentStart = request.search(/\n\nAttachments:\n\nAttachment 1: /);
  return attachmentStart < 0 ? request : request.slice(0, attachmentStart);
}

function readRequestTurn(message: AssistantChainMessage) {
  if (message.role !== 'user' || message.hidden || message.status === 'queued') return;
  const { source, completionProofFollowUp } = message.metadata ?? {};
  if (completionProofFollowUp === true || source === 'agent_coordination' ||
      source === 'hidden_queued_user_message' || source === 'task_provider_recovery' ||
      source === 'native_user_input_pending' || source === 'pending_todo_automation' || source === 'task_lifecycle' ||
      source === 'tool_rejection_reason' || source === 'agent_tool_withdrawal' || source === 'user_tool_execution') return;
  const text = stripPastedTags(readMessageText(resolveMessageContentText(message.content).trim())).trim();
  if (/^Hint:\s/.test(text) || isDesktopRestartNotice({ role: message.role, content: text })) return;
  const body = text || message.attachments?.map(attachment => attachment.name).filter(Boolean).join(', ');
  if (!body) return;
  return {
    text: body.replace(/\s+/g, ' '),
    sender: resolveMessageSenderLabel({ message, isAssistantMessage: false }),
    timestamp: Date.parse(String(message.timestamp)),
  };
}

async function readChatAsk(scope: OriginScope, signal: AbortSignal): Promise<ChatAsk> {
  const { deviceId, employeeId, sessionId, creation } = scope;
  let messageOffset = 0;
  let messageCursor: string | undefined;
  let firstTurn: ReturnType<typeof readRequestTurn>;
  let hasMultipleTurns = false;
  for (;;) {
    const response = await runtimeAPI.instance.getChat(sessionId, employeeId, {
      includeMessages: true, includeToolExecutions: false, messageLimit: 50, messageOffset, messageCursor,
    }, deviceId, { signal, revalidateAuthorization: true, notificationRead: true, timeoutMs: 10_000 });
    const conversation = resolveRuntimeChatConversation(response);
    if (response.success === false || !conversation?.sessionContext || conversation.id !== sessionId || conversation.employeeId !== employeeId ||
        !customerHostChatDeviceMatches(deviceId, conversation.sessionContext?.deviceId, conversation.employeeId)) {
      throw new Error('The original chat could not be verified.');
    }
    const { hasOlderMessages, nextMessageCursor, nextMessageOffset, totalMessages, taskId } = conversation.sessionContext;
    const agentName = conversation.agentName?.trim();
    const forwarding = readChatForwardingTarget(conversation, sessionId, scope);
    for (const message of conversation.messages) {
      const candidate = readRequestTurn(message);
      if (!candidate) continue;
      if (!creation) {
        firstTurn = candidate;
        break;
      }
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

async function readOriginScope(scope: ChatScope, taskId: string, signal: AbortSignal): Promise<OriginScope | undefined> {
  const result = await executeTool({
    toolName: 'p1_task', args: { action: 'get', taskId }, ...scope, persistExecution: false,
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    x_aglit_ai_tool_reason: 'Read the task’s original request link',
  });
  const task = result.data?.task as TaskLineage | undefined;
  if (!result.success || task?.id !== taskId) throw new Error('The original task could not be verified.');
  const origin = task.reassignmentOrigin;
  if (origin?.taskId === taskId && origin.deviceId && origin.employeeId && origin.sessionId) return origin;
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

async function readOriginalAsk(scope: AskScope, signal: AbortSignal) {
  let unavailable = false;
  let agentName: string | undefined;
  const visited = new Set<string>();
  let current: OriginScope | undefined = scope;
  let taskId = scope.taskId;
  for (let hop = 0; current && hop < 5; hop++) {
    const key = JSON.stringify([current.deviceId, current.employeeId, current.sessionId, current.creation?.taskId]);
    if (visited.has(key)) break;
    visited.add(key);
    const chat: ChatAsk | undefined = await readChatAsk(current, signal).catch(() => {
      signal.throwIfAborted();
      unavailable = true;
      return undefined;
    });
    if (hop === 0) agentName = chat?.agentName;
    if (chat?.message) return { agentName, message: chat.message, unavailable: false };
    if (current.creation) break;
    if (chat?.forwarding) {
      current = chat.forwarding;
      continue;
    }
    taskId = chat?.taskId || taskId;
    if (!taskId) break;
    try {
      const origin = await readOriginScope(current, taskId, signal);
      current = origin;
      taskId = origin?.taskId || taskId;
    } catch {
      signal.throwIfAborted();
      unavailable = true;
      break;
    }
  }
  return { agentName, message: undefined, unavailable };
}

export function useNotificationOriginalAsk(scope: AskScope) {
  const { deviceId, employeeId, sessionId, taskId } = scope;
  const identity = useTaskQueryIdentity(deviceId);
  return useQuery<Awaited<ReturnType<typeof readOriginalAsk>>>({
    queryKey: ['notification-original-message', identity.key, deviceId, employeeId, sessionId, taskId],
    enabled: identity.ready && Boolean(deviceId && employeeId && sessionId),
    // Cross-device reads can time out while a peer or relay is cold. Keep an
    // unavailable result as data (agentName is still useful), but treat it as
    // stale and read again shortly instead of caching the failure for a minute.
    staleTime: query => query.state.data?.unavailable ? 0 : 60_000,
    refetchInterval: query => query.state.data?.unavailable && !query.state.data.message &&
      query.state.dataUpdateCount < 3 ? 2_000 * query.state.dataUpdateCount : false,
    retry: false, refetchOnWindowFocus: false,
    queryFn: ({ signal }) => readOriginalAsk(scope, signal),
  });
}

export function NotificationOriginalAsk({ scope }: { scope: AskScope }) {
  const { data: ask, isError, isPending } = useNotificationOriginalAsk(scope);
  if (!scope.deviceId || !scope.employeeId || !scope.sessionId) return null;
  const message = ask?.message;
  if (!message) {
    const status = isError || ask?.unavailable ? 'Could not load the original message.' :
      isPending ? 'Loading original message…' : null;
    return status && <p role="status" className="text-xs text-[var(--aglit-color-secondary)]">{status}</p>;
  }
  return <UserCard data-notification-original-ask data-swipe-ignore aria-label="Original message"
    className={getChatCardBubbleClass('user')}>
    <ChatMessageSender role="user" name={message.sender} />
    <p className="chat-message-user-text line-clamp-2 text-sm leading-relaxed">{message.text}</p>
  </UserCard>;
}
