import { useRef, useState } from 'react';
import type { RuntimeAPI } from '../../api/runtime-api';

export async function sendTaskContinue(
  client: Pick<RuntimeAPI, 'sendMessage'>,
  scope: { employeeId: string; sessionId: string; deviceId?: string | null },
  clientMessageId: string,
) {
  const { employeeId, sessionId, deviceId } = scope;
  const result = await client.sendMessage('Continue', employeeId, sessionId, { deviceId, clientMessageId });
  if (!result.success || result.sessionId !== sessionId) throw new Error('The message could not be confirmed.');
}

export function TaskContinueButton({ onClick, disabled, className }: {
  onClick: () => void;
  disabled?: boolean;
  className: string;
}) {
  return <button type="button" onClick={onClick} disabled={disabled} className={className}>Continue</button>;
}

export function TaskChatContinueButton({ disabled, onSend, onError }: {
  disabled?: boolean;
  onSend: (clientMessageId: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [locked, setLocked] = useState(false);
  const submission = useRef({ locked: false, id: '' });
  const send = async () => {
    if (disabled || submission.current.locked) return;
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
  return <TaskContinueButton disabled={disabled || locked} onClick={() => void send()}
    className="mb-2 min-h-9 rounded-full border border-[var(--aglit-color-border)] px-3 text-xs font-medium text-[var(--aglit-color-text)] disabled:opacity-50" />;
}
