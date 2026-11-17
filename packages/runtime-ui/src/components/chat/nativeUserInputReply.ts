import type { NativeUserInputAnswers, NativeUserInputRequest, SessionPausedAction } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';
import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';

/** Clear both live activity and the timeline snapshot once a question is resolved. */
export function clearAnsweredNativeInput(action: SessionPausedAction, deviceId: string | null) {
  const { employeeId, sessionId, id } = action;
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

export async function submitNativeInputAnswer(
  action: SessionPausedAction,
  userInputAnswers: NativeUserInputAnswers,
  deviceId: string | null
): Promise<void> {
  const { employeeId, sessionId } = action;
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
    if (error instanceof NativeInputClosedError ||
        (error instanceof Error && error.message.includes('The original native question is no longer waiting'))) {
      clearAnsweredNativeInput(action, deviceId);
      throw new NativeInputClosedError();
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
