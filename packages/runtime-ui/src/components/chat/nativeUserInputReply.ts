import type { NativeUserInputRequest, SessionPausedAction } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';

export function getChatReplyQuestion(request: NativeUserInputRequest | undefined) {
  const [question] = request?.questions ?? [];
  return request?.questions.length === 1 && !question?.isSecret ? question : undefined;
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
  const question = getChatReplyQuestion(action?.userInputRequest);
  if (!action || !question) return;
  const { employeeId, sessionId } = action;
  return getRuntimeAPI().approvePendingTool(action.id, {
    employeeId,
    sessionId,
    ...(deviceId ? { ownerScope: { deviceId, employeeId } } : {}),
    userInputAnswers: { [question.id]: { answers: [text] } },
  }).then(result => {
    if (!result.success) throw new Error('The question is no longer waiting for an answer.');
  });
}
