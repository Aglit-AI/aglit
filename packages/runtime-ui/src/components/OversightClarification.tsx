import type { NativeUserInputAnswers, SessionPausedAction } from '@aglit-ai/types';
import { useRef, useState } from 'react';
import { glassButtonClass, glassFieldClass, glassSecondaryClass } from './glass/LiquidGlass';
import { GlassComposer } from './notifications/ChatScreenStage';
import type { OversightItem } from './approvalOversightModel';
import { SuggestedReplyChip } from './chat/shared/SuggestedReplyChip';
import { submitNativeInputAnswer } from './chat/nativeUserInputReply';

export function OversightClarification({ row, action, onBusyChange, onAnswered, onSkip, onSend }: {
  row: Extract<OversightItem, { kind: 'clarification' }>;
  action: SessionPausedAction;
  onBusyChange: (value: boolean) => void;
  onAnswered: () => void;
  onSkip?: () => void;
  /** Sends behind the next card instead of waiting here. */
  onSend?: (task: () => Promise<void>) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const [previousAnswers, setPreviousAnswers] = useState<NativeUserInputAnswers>({});
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const inFlight = useRef(false);
  const submit = async (answers: NativeUserInputAnswers) => {
    if (!action || inFlight.current) return;
    if (onSend) {
      if (action.employeeId !== row.employeeId || action.sessionId !== row.sessionId) {
        setError('The question no longer belongs to this chat.');
        return;
      }
      onSend(async () => { await submitNativeInputAnswer(action, answers, row.deviceId ?? null); });
      return;
    }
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
  if (sent) return null;
  if (!question) return null;
  return <div className="space-y-3">
    <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      submitReply(answer);
    }}>
      {questions.length > 1 && <p className="text-xs text-[var(--aglit-color-secondary)]">Question {questionIndex + 1} of {questions.length}</p>}
      <p className="whitespace-pre-wrap break-words text-sm font-semibold leading-snug text-[var(--aglit-color-text)]">{question.question}</p>
      {question.options?.length ? <div className="flex min-w-0 gap-2 overflow-x-auto pb-1" role="group" aria-label="Suggested replies">{question.options.map(option =>
        <SuggestedReplyChip key={option.label} label={option.label.replace(/\s*\(recommended\)\s*$/i, '')}
          disabled={busy} title={option.description} onClick={() => submitReply(option.label)} />)}</div> : null}
      {question.isSecret ? <label className="block">
        <span className="sr-only">Private answer</span>
        <input type="password" autoComplete="off" value={answer} disabled={busy}
          onChange={event => setAnswer(event.target.value)} placeholder="Private answer, then Enter"
          className={glassFieldClass} />
      </label> : null}
      {onSkip && <button type="button" disabled={busy} onClick={onSkip} className={`${glassButtonClass} ${glassSecondaryClass}`}>Skip</button>}
    </form>
    {!question.isSecret && <GlassComposer value={answer} onChange={setAnswer} onSubmit={() => submitReply(answer)}
      placeholder={lastQuestion ? 'Or write an answer…' : 'Answer, then next question…'} disabled={busy} busy={busy}
      label="Your answer" />}
    {error && <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{error}</p>}
  </div>;
}
