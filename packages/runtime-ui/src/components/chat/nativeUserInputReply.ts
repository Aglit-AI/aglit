import type { NativeUserInputRequest, SessionPausedAction } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';
import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';

/** Clear both live activity and the timeline snapshot after the runtime accepts an answer. */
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

export function replyToNativeInput(
  action: SessionPausedAction | undefined,
  text: string,
  deviceId: string | null
): Promise<void> | undefined {
  const request = action?.userInputRequest;
  if (!action || !request || !canReplyToNativeInput(request) || !text.trim()) return;
  const { employeeId, sessionId } = action;
  return getRuntimeAPI().approvePendingTool(action.id, {
    employeeId,
    sessionId,
    ...(deviceId ? { ownerScope: { deviceId, employeeId } } : {}),
    // A chat reply addresses the question group. Preserve the user's exact words
    // for every question rather than infer choices or leave its native RPC waiting.
    userInputAnswers: Object.fromEntries(request.questions.map(question =>
      [question.id, { answers: [text] }]
    )),
  }).then(result => {
    if (!result.success) throw new Error('The question is no longer waiting for an answer.');
    clearAnsweredNativeInput(action, deviceId);
  });
}
