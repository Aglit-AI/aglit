import { type ContextType, type ReactNode, useContext, useId, useRef, useState } from 'react';
import type { NativeUserInputAnswers, NativeUserInputRequest } from '@aglit-ai/types';

import { MessageCircle } from 'lucide-react';

import { HorizontalScrollbar } from '../shared/HorizontalScrollbar';
import { canReplyToNativeInput } from './nativeUserInputReply';
import { NativeUserInputQuestion, NativeUserInputResourceContext, NativeUserInputTakeover } from './NativeUserInputResource';

type Props = {
  request: NativeUserInputRequest;
  onAnswer: (answers: NativeUserInputAnswers) => Promise<void>;
  answerInPlace?: boolean;
  takeover?: ContextType<typeof NativeUserInputResourceContext>;
};

/** One row of answer options that scrolls sideways: swipe, trackpad, or the hover-revealed bar. */
export function InputOptions({ children }: { children: ReactNode }) {
  const rowRef = useRef<HTMLDivElement>(null);
  return (
    <div className="min-w-0 [&:hover>.aglit-horizontal-scrollbar]:opacity-100 [&>.aglit-horizontal-scrollbar:disabled]:hidden">
      <div ref={rowRef} className="flex gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {children}
      </div>
      <HorizontalScrollbar target={rowRef} label="Scroll answer options" />
    </div>
  );
}

/** One compact presentation for every native request. */
export function NativeUserInputCard({ request, onAnswer, answerInPlace = false, takeover }: Props) {
  const contextTakeover = useContext(NativeUserInputResourceContext);
  const resourceContext = takeover ?? contextTakeover;
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const questionId = useId();
  const chatReply = !answerInPlace && canReplyToNativeInput(request);
  const hasPrivateAnswer = request.questions.some(question => question.isSecret);
  const complete = request.questions.every(question => answers[question.id]?.trim());

  const submit = (values: Record<string, string>) => {
    if (submitting.current || !request.questions.every(question => values[question.id]?.trim())) return;
    submitting.current = true;
    setSending(true);
    setError('');
    const response: NativeUserInputAnswers = Object.fromEntries(request.questions.map(question =>
      [question.id, { answers: [values[question.id].trim()] }]
    ));
    void onAnswer(response).then(() => setAnswered(true)).catch(reason => {
      setError(reason instanceof Error ? reason.message : 'Unable to send the answer.');
      submitting.current = false;
      setSending(false);
    });
  };

  const choose = (id: string, value: string) => {
    const next = { ...answers, [id]: value };
    setAnswers(next);
    submit(next);
  };

  if (answered) return null;
  return (
    <section data-testid="native-user-input-card" aria-label="Your input"
      className="my-2 min-w-0 max-w-[720px] space-y-2 rounded-2xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] p-2.5 text-[var(--aglit-color-text)]">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--aglit-color-secondary)]">
        <MessageCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        Needs input
      </p>
      {request.questions.map((question, index) => (
        <div key={question.id} role="group" aria-labelledby={`${questionId}-${index}`} className="min-w-0 space-y-1.5">
          <p id={`${questionId}-${index}`} className="whitespace-pre-wrap break-words text-sm font-semibold leading-snug"><NativeUserInputQuestion text={question.question} scope={resourceContext?.scope} /></p>
          {question.options?.length ? (
            <InputOptions>
              {question.options.map(option => (
                <button key={option.label} type="button" disabled={sending} title={option.description}
                  aria-pressed={answers[question.id] === option.label}
                  className={`min-h-9 shrink-0 whitespace-nowrap rounded-lg border px-3 py-2 text-left text-xs font-semibold text-[var(--aglit-color-text)] transition-colors hover:enabled:bg-[var(--aglit-color-surface)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--aglit-color-secondary)] disabled:opacity-50 ${answers[question.id] === option.label ? 'border-current [background:var(--aglit-composer-fill)]' : 'border-[var(--aglit-line-soft)] [background:var(--aglit-composer-fill)]'}`}
                  onClick={() => choose(question.id, option.label)}>
                  {option.label.replace(/\s*\(recommended\)\s*$/i, '')}
                </button>
              ))}
            </InputOptions>
          ) : null}
          {question.isSecret || (!chatReply && (!question.options?.length || question.isOther)) ? (
            <label className="block text-xs">
              {question.isSecret ? 'Private answer' : 'Your answer'}
              <input type={question.isSecret ? 'password' : 'text'} autoComplete="off" disabled={sending}
                className="mt-1 min-h-10 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-base text-neutral-950"
                value={question.options?.some(option => option.label === answers[question.id]) ? '' : answers[question.id] ?? ''}
                onKeyDown={event => {
                  if (!answerInPlace || event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  event.preventDefault();
                  if (!event.repeat) submit(answers);
                }}
                onChange={event => setAnswers(previous => ({ ...previous, [question.id]: event.target.value }))} />
            </label>
          ) : null}
        </div>
      ))}
      {resourceContext && <NativeUserInputTakeover {...resourceContext} />}
      {!chatReply ? <button type="button" disabled={!complete || sending} onClick={() => submit(answers)}
        className="min-h-8 rounded-lg bg-neutral-950 px-3 py-1 text-xs font-medium text-white disabled:opacity-40">
        {sending ? 'Sending answer…' : hasPrivateAnswer ? 'Send private answer' : 'Send answer'}
      </button> : <p className="text-[11px] leading-4 opacity-70">
        {sending ? 'Sending answer…' : request.questions.some(question => question.options?.length)
          ? request.questions.length > 1 ? 'Choose an answer for each question, or reply in chat.' : 'Or reply in chat.'
          : 'Reply in chat.'}
      </p>}
      {error ? <p role="alert" className="text-xs text-red-600">{error}</p> : null}
    </section>
  );
}
