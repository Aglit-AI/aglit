import type { SessionPausedAction } from '@aglit-ai/types';
import { useRef, useState } from 'react';
import { runtimeAPI } from '../api/runtime-api';
import type { OversightItem } from './approvalOversightModel';
import { NativeUserInputCard } from './chat/NativeUserInputCard';
import { clearAnsweredNativeInput, getChatReplyQuestion } from './chat/nativeUserInputReply';

export function OversightClarification({ row, action, onBusyChange, onAnswered, onSkip }: {
  row: Extract<OversightItem, { kind: 'clarification' }>;
  action: SessionPausedAction;
  onBusyChange: (value: boolean) => void;
  onAnswered: () => void;
  onSkip?: () => void;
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
      <p className="whitespace-pre-wrap break-words text-sm leading-5">{question.question}</p>
      {question.options?.length ? <div className="flex flex-wrap gap-1.5">{question.options.map(option =>
        <button key={option.label} type="button" disabled={busy} title={option.description}
          onClick={() => setAnswer(option.label)}
          className={`min-h-9 rounded-lg border px-2.5 text-xs font-medium ${answer === option.label ? 'border-neutral-900 bg-neutral-100' : 'border-neutral-200'}`}>
          {option.label}
        </button>)}</div> : null}
      <label className="block">
        <span className="sr-only">Your clarification</span>
        <textarea value={answer} onChange={event => setAnswer(event.target.value)} disabled={busy}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            if (!event.repeat && !busy && answer.trim()) event.currentTarget.form?.requestSubmit();
          }}
          rows={2} className="block w-full resize-y rounded-lg border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-950 focus:border-neutral-400 focus:outline-none focus:ring-1 focus:ring-neutral-400"
          placeholder="Write your answer…" />
      </label>
      <div className="flex items-center gap-2">
        <button type="submit" disabled={busy || !answer.trim()}
          className="min-h-10 rounded-lg bg-neutral-950 px-3 text-sm font-medium text-white disabled:opacity-40">
          {busy ? 'Sending…' : 'Send clarification'}
        </button>
        {onSkip && <button type="button" disabled={busy} onClick={onSkip}
          className="min-h-10 rounded-lg px-3 text-sm font-medium text-neutral-600 hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400">Skip</button>}
      </div>
    </form> : action?.userInputRequest ?
      <div><NativeUserInputCard request={action.userInputRequest} onAnswer={submit} answerInPlace />
        {onSkip && <button type="button" disabled={busy} onClick={onSkip} className="min-h-10 rounded-lg px-3 text-sm text-neutral-600 hover:bg-neutral-100">Skip</button>}</div> : null}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </div>;
}
