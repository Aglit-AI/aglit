import type { SessionPausedAction } from '@aglit-ai/types';
import { useRef, useState } from 'react';
import { runtimeAPI } from '../api/runtime-api';
import type { OversightItem } from './approvalOversightModel';
import { NativeUserInputCard } from './chat/NativeUserInputCard';
import { clearAnsweredNativeInput, getChatReplyQuestion } from './chat/nativeUserInputReply';

export function OversightClarification({ row, action, onBusyChange, onAnswered }: {
  row: Extract<OversightItem, { kind: 'clarification' }>;
  action: SessionPausedAction;
  onBusyChange: (value: boolean) => void;
  onAnswered: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const inFlight = useRef(false);
  const submit = async (answers: import('@aglit-ai/types').NativeUserInputAnswers) => {
    if (!action || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    onBusyChange(true);
    setError('');
    try {
      const result = await runtimeAPI.instance.approvePendingTool(action.id, {
        employeeId: row.employeeId, sessionId: row.sessionId, userInputAnswers: answers,
        ownerScope: { deviceId: row.deviceId, employeeId: row.employeeId },
      });
      if (!result.success || result.result?.success === false || result.result?.alreadyResolved) throw new Error('The question is no longer waiting for an answer.');
      clearAnsweredNativeInput(action, row.deviceId);
      setSent(true);
      onAnswered();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to send the answer.');
      throw reason;
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  };
  const question = getChatReplyQuestion(action?.userInputRequest);
  if (sent) return <p role="status" className="text-sm text-emerald-700">Answer sent to the original chat.</p>;
  return <div className="space-y-3">
    {question ? <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      if (answer.trim()) void submit({ [question.id]: { answers: [answer.trim()] } }).catch(() => {});
    }}>
      <p className="whitespace-pre-wrap break-words text-sm leading-6">{question.question}</p>
      {question.options?.length ? <div className="flex flex-wrap gap-2">{question.options.map(option =>
        <button key={option.label} type="button" disabled={busy} title={option.description}
          onClick={() => setAnswer(option.label)}
          className={`min-h-10 rounded-lg border px-3 text-sm ${answer === option.label ? 'border-neutral-900 bg-neutral-100' : 'border-neutral-200'}`}>
          {option.label}
        </button>)}</div> : null}
      <label className="block text-xs font-medium">Your clarification
        <textarea value={answer} onChange={event => setAnswer(event.target.value)} disabled={busy}
          rows={3} className="mt-1 w-full rounded-lg border border-neutral-300 bg-white p-3 text-base text-neutral-950"
          placeholder="Write your answer…" />
      </label>
      <button type="submit" disabled={busy || !answer.trim()}
        className="min-h-10 rounded-lg bg-neutral-950 px-3 text-sm font-medium text-white disabled:opacity-50">
        {busy ? 'Sending…' : 'Send clarification'}
      </button>
    </form> : action?.userInputRequest ?
      <NativeUserInputCard request={action.userInputRequest} onAnswer={submit} /> : null}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </div>;
}
