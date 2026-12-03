import type { NativeUserInputAnswers, NativeUserInputRequest, SessionConversation, SessionPausedAction } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';
import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';

/** Clear both live activity and the timeline snapshot once a question is resolved. */
export function clearAnsweredNativeInput(action: SessionPausedAction, deviceId: string | null) {
  const { employeeId, sessionId, id } = action;
  if (!sessionId) return;
  const store = useSessionConversationStore.getState();
  const conversation = store.getConversation(sessionId, deviceId ? { deviceId, employeeId } : undefined);
  if (conversation?.employeeId === employeeId && conversation.pausedAction?.id === id) {
    store.updateConversation(sessionId, {
      ...conversation,
      pausedAction: null,
      sessionContext: { ...conversation.sessionContext, awaitingUserMessage: false, hasPendingApproval: false },
    });
  }
  useSessionStreamingStore.getState().clearPausedAction(sessionId, id);
}

export function getChatReplyQuestion(request: NativeUserInputRequest | undefined) {
  const [question] = request?.questions ?? [];
  return request?.questions.length === 1 && !question?.isSecret ? question : undefined;
}

export function canReplyToNativeInput(request: NativeUserInputRequest | undefined): boolean {
  return Boolean(request?.questions.length && request.questions.every(question => !question.isSecret));
}

export function getPendingNativeInput(
  action: SessionPausedAction | null | undefined,
  sessionId: string | null | undefined,
  employeeId: string | null | undefined
) {
  return action?.type === 'manual' && action.status === 'pending' && action.userInputRequest &&
    action.sessionId === sessionId && action.employeeId === employeeId ? action : undefined;
}

export class NativeInputClosedError extends Error {
  constructor() {
    super('This question is no longer waiting for an answer.');
  }
}

async function hasMatchingAnswerReceipt(
  action: SessionPausedAction,
  answers: NativeUserInputAnswers,
  deviceId: string | null
): Promise<boolean> {
  const request = action.userInputRequest;
  const question = getChatReplyQuestion(request);
  if (!request || !question || !deviceId || !action.sessionId) return false;
  const values = answers[question.id]?.answers;
  // The transcript preserves a single nonsecret answer verbatim.
  if (values?.length !== 1 || !values[0]) return false;
  const result = await getRuntimeAPI().getChat(action.sessionId, action.employeeId, {
    includeMessages: true, includeToolExecutions: false, messageLimit: 20,
  }, deviceId, { fresh: true, revalidateAuthorization: true, notificationRead: true, timeoutMs: 5000 });
  const chat = (result.conversation ?? result.chat) as SessionConversation | undefined;
  return Boolean(result.success !== false && chat && chat.id === action.sessionId &&
    chat.employeeId === action.employeeId && chat.sessionContext?.deviceId === deviceId &&
    chat.messages?.some(message => message.role === 'user' && message.content === values[0] &&
      message.metadata?.source === 'native_user_input' &&
      message.metadata.nativeUserInputItemId === request.itemId &&
      message.metadata.nativeThreadId === request.threadId && message.metadata.nativeTurnId === request.turnId));
}

export async function submitNativeInputAnswer(
  action: SessionPausedAction,
  userInputAnswers: NativeUserInputAnswers,
  deviceId: string | null
): Promise<void> {
  const { employeeId, sessionId } = action;
  if (!sessionId) throw new Error('Open the original chat to answer this question.');
  try {
    const response = await getRuntimeAPI().approvePendingTool(action.id, {
      employeeId,
      sessionId,
      ...(deviceId ? { ownerScope: { deviceId, employeeId } } : {}),
      userInputAnswers,
    });
    if (response.result?.alreadyResolved) throw new NativeInputClosedError();
    if (!response.success || response.result?.success === false) {
      throw new Error(response.error || response.result?.message || 'Unable to send the answer.');
    }
  } catch (error) {
    const closed = error instanceof NativeInputClosedError ||
      (error instanceof Error && error.message.includes('The original native question is no longer waiting'));
    const status = (error as { status?: number } | null)?.status;
    const uncertain = status === 408 || status === 502 || status === 503 || status === 504 ||
      (typeof status === 'number' && status >= 520 && status <= 530) ||
      (error instanceof Error && (error.name === 'TimeoutError' ||
        (error instanceof TypeError && /network|fetch|load failed/i.test(error.message))));
    if (closed || uncertain) {
      const delivered = await hasMatchingAnswerReceipt(action, userInputAnswers, deviceId).catch(() => false);
      if (delivered || closed) clearAnsweredNativeInput(action, deviceId);
      if (delivered) return;
      if (closed) throw new NativeInputClosedError();
      throw new Error('Couldn’t confirm delivery. Check the original chat before sending again.');
    }
    throw error;
  }
  clearAnsweredNativeInput(action, deviceId);
}

export function replyToNativeInput(
  action: SessionPausedAction | undefined,
  text: string,
  deviceId: string | null
): Promise<void> | undefined {
  const request = action?.userInputRequest;
  if (!action || !request || !canReplyToNativeInput(request) || !text.trim()) return;
  // A chat reply addresses the group. Send the user's exact words for each question.
  const answers = Object.fromEntries(request.questions.map(question =>
    [question.id, { answers: [text] }]
  ));
  return submitNativeInputAnswer(action, answers, deviceId);
}
