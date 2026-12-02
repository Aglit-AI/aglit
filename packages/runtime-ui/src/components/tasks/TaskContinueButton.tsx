import { useRef, useState } from 'react';
import { TASK_CONTINUE_MESSAGE } from '@aglit-ai/types';
import type { RuntimeAPI } from '../../api/runtime-api';
import { SuggestedReplyChip } from '../chat/shared/SuggestedReplyChip';

export { TASK_CONTINUE_MESSAGE };

export async function sendTaskContinue(
  client: Pick<RuntimeAPI, 'sendMessage'>,
  scope: { employeeId: string; sessionId: string; deviceId?: string | null },
  clientMessageId: string,
  message = TASK_CONTINUE_MESSAGE,
) {
  const { employeeId, sessionId, deviceId } = scope;
  const result = await client.sendMessage(message, employeeId, sessionId, { deviceId, clientMessageId });
  if (!result.success || result.sessionId !== sessionId) throw new Error('The message could not be confirmed.');
}

export function TaskContinueButton({ onClick, disabled, className, label = TASK_CONTINUE_MESSAGE }: {
  onClick: () => void;
  disabled?: boolean;
  className: string;
  /** A shorter button label where the row must fit on one line; the message sent is unchanged. */
  label?: string;
}) {
  return <button type="button" onClick={onClick} disabled={disabled} className={className}
    title={TASK_CONTINUE_MESSAGE} aria-label={TASK_CONTINUE_MESSAGE}>{label}</button>;
}

export function TaskContinueSuggestion({ available, onSend, onError }: {
  available: boolean;
  onSend: (clientMessageId: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [locked, setLocked] = useState(false);
  const submission = useRef({ locked: false, id: '' });
  const send = async () => {
    if (!available || submission.current.locked) return;
    const current = submission.current;
    current.id ||= crypto.randomUUID();
    current.locked = true;
    setLocked(true);
    try {
      await onSend(current.id);
    } catch (error) {
      current.locked = false;
      setLocked(false);
      onError(error instanceof Error ? error.message : 'Continue could not be sent.');
    }
  };
  if (!available || locked) return null;
  return <SuggestedReplyChip label={TASK_CONTINUE_MESSAGE} onClick={() => void send()} />;
}
