import type { NativeUserInputAnswers, SessionPausedAction } from '@aglit-ai/types';
import { useRef, useState } from 'react';
import { primaryApprovalActionClass, secondaryApprovalActionClass } from './approvalActionStyles';
import type { OversightItem } from './approvalOversightModel';
import { SuggestedReplyChip } from './chat/shared/SuggestedReplyChip';
import { submitNativeInputAnswer } from './chat/nativeUserInputReply';

export function OversightClarification({ row, action, onBusyChange, onAnswered, onSkip }: {
  row: Extract<OversightItem, { kind: 'clarification' }>;
  action: SessionPausedAction;
  onBusyChange: (value: boolean) => void;
  onAnswered: () => void;
  onSkip?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const [previousAnswers, setPreviousAnswers] = useState<NativeUserInputAnswers>({});
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const inFlight = useRef(false);
  const submit = async (answers: NativeUserInputAnswers) => {
    if (!action || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    onBusyChange(true);
    setError('');
    try {
      if (action.employeeId !== row.employeeId || action.sessionId !== row.sessionId) {
        throw new Error('The question no longer belongs to this chat.');
      }
      await submitNativeInputAnswer(action, answers, row.deviceId ?? null);
      setPreviousAnswers({});
      setAnswer('');
      setSent(true);
      onAnswered();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to send the answer.');
    } finally {
      inFlight.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  };
  const questions = action.userInputRequest?.questions ?? [];
  const questionIndex = Object.keys(previousAnswers).length;
  const question = questions[questionIndex];
  const lastQuestion = questionIndex === questions.length - 1;
  const previousQuestion = questions[questionIndex - 1];
  const goBack = () => {
    if (!previousQuestion || inFlight.current) return;
    const { [previousQuestion.id]: previousAnswer, ...remainingAnswers } = previousAnswers;
    setPreviousAnswers(remainingAnswers);
    setAnswer(previousQuestion.isSecret ? '' : previousAnswer?.answers[0] ?? '');
    setError('');
  };
  const submitReply = (text: string) => {
    const reply = text.trim();
    if (!question || !reply || inFlight.current) return;
    const answers = { ...previousAnswers, [question.id]: { answers: [reply] } };
    if (lastQuestion) {
      void submit(answers);
    } else {
      setPreviousAnswers(answers);
      setAnswer('');
    }
  };
  if (sent) return <p role="status" className="text-sm text-emerald-700">Answer sent to the original chat.</p>;
  if (!question) return null;
  return <div className="space-y-3">
    <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      submitReply(answer);
    }}>
      {questions.length > 1 && <p className="text-xs text-neutral-500">Question {questionIndex + 1} of {questions.length}</p>}
      <p className="whitespace-pre-wrap break-words text-sm leading-5">{question.question}</p>
      {question.options?.length ? <div className="flex min-w-0 gap-2 overflow-x-auto pb-1" role="group" aria-label="Suggested replies">{question.options.map(option =>
        <SuggestedReplyChip key={option.label} label={option.label.replace(/\s*\(recommended\)\s*$/i, '')}
          disabled={busy} title={option.description} onClick={() => submitReply(option.label)} />)}</div> : null}
      <label className="block">
        <span className="sr-only">{question.isSecret ? 'Private answer' : 'Your clarification'}</span>
        {question.isSecret ? <input type="password" autoComplete="off" value={answer} disabled={busy}
          onChange={event => setAnswer(event.target.value)} placeholder="Write your private answer…"
          className="block w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-950 focus:border-neutral-400 focus:outline-none focus:ring-1 focus:ring-neutral-400" /> :
        <textarea value={answer} onChange={event => setAnswer(event.target.value)} disabled={busy}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            if (!event.repeat && !busy && answer.trim()) event.currentTarget.form?.requestSubmit();
          }}
          rows={2} className="block w-full resize-y rounded-lg border border-neutral-200 bg-white px-3 py-2 text-base text-neutral-950 focus:border-neutral-400 focus:outline-none focus:ring-1 focus:ring-neutral-400"
          placeholder="Write your answer…" />}
      </label>
      <div className="flex items-center gap-2">
        {previousQuestion && <button type="button" disabled={busy} onClick={goBack} className={secondaryApprovalActionClass}>Back</button>}
        {onSkip && <button type="button" disabled={busy} onClick={onSkip} className={secondaryApprovalActionClass}>Skip</button>}
        <button type="submit" disabled={busy || !answer.trim()}
          className={`flex-1 ${primaryApprovalActionClass}`}>
          {busy ? 'Sending…' : lastQuestion ? 'Send clarification' : 'Next question'}
        </button>
      </div>
    </form>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </div>;
}
