import { useId, useRef, useState } from 'react';
import type { NativeUserInputAnswers, NativeUserInputRequest } from '@aglit-ai/types';

import { getChatReplyQuestion } from './nativeUserInputReply';

type Props = {
  request: NativeUserInputRequest;
  onAnswer: (answers: NativeUserInputAnswers) => Promise<void>;
};

/** Presentation of the original native request; the runtime validates and resolves its RPC. */
export function NativeUserInputCard({ request, onAnswer }: Props) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const questionId = useId();
  const replyQuestion = getChatReplyQuestion(request);
  const complete = request.questions.every(question => answers[question.id]?.trim());

  const submit = (response: NativeUserInputAnswers) => {
    if (submitting.current) return;
    submitting.current = true;
    setSending(true);
    setError('');
    void onAnswer(response).then(() => setAnswered(true)).catch(reason => {
      setError(reason instanceof Error ? reason.message : 'Unable to send the answer.');
      submitting.current = false;
      setSending(false);
    });
  };

  if (answered) return null;
  if (replyQuestion) {
    return (
      <section data-testid="native-user-input-card" aria-labelledby={questionId}
        className="my-3 min-w-0 max-w-[720px] space-y-1.5 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-neutral-900">
        <p id={questionId} className="whitespace-pre-wrap break-words text-xs leading-4">{replyQuestion.question}</p>
        {replyQuestion.options?.length ? (
          <div className="flex flex-wrap gap-1.5">
            {replyQuestion.options.map(option => (
              <button key={option.label} type="button" disabled={sending} title={option.description}
                className="min-h-8 max-w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1 text-left text-xs font-medium text-neutral-800 transition-colors hover:enabled:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400 disabled:opacity-50"
                onClick={() => submit({ [replyQuestion.id]: { answers: [option.label] } })}>
                {option.label}
              </button>
            ))}
          </div>
        ) : null}
        <p className="text-[11px] leading-4 opacity-70">
          {sending ? 'Sending answer…' : replyQuestion.options?.length ? 'Or reply in chat.' : 'Reply in chat.'}
        </p>
        {error ? <p role="alert" className="text-xs text-red-600">{error}</p> : null}
      </section>
    );
  }

  return (
    <form data-testid="native-user-input-card" className="my-3 min-w-0 space-y-4 rounded-2xl border border-neutral-200 bg-white p-4 text-neutral-900"
      onSubmit={event => {
        event.preventDefault();
        if (!complete) return;
        submit(Object.fromEntries(request.questions.map(question =>
          [question.id, { answers: [answers[question.id].trim()] }]
        )));
      }}>
      {request.questions.map(question => (
        <fieldset key={question.id} disabled={sending} className="space-y-2">
          <legend className="text-xs font-semibold">{question.header}</legend>
          <p className="whitespace-pre-wrap text-sm">{question.question}</p>
          {question.options?.map(option => (
            <label key={option.label} className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border px-3 py-3 text-sm transition-colors focus-within:ring-2 focus-within:ring-neutral-400 ${answers[question.id] === option.label ? 'border-neutral-900 bg-neutral-50' : 'border-neutral-200 bg-white hover:bg-neutral-50'}`}>
              <input type="radio" className="mt-0.5 h-4 w-4 shrink-0 accent-neutral-950" name={question.id} value={option.label}
                checked={answers[question.id] === option.label}
                onChange={() => setAnswers(previous => ({ ...previous, [question.id]: option.label }))} />
              <span><span className="font-medium">{option.label}</span>
                {option.description ? <span className="block text-xs text-neutral-600">{option.description}</span> : null}</span>
            </label>
          ))}
          {!question.options?.length || question.isOther ? (
            <label className="block space-y-1 text-xs">
              <span>{question.options?.length ? 'Other answer' : 'Your answer'}</span>
              <input type={question.isSecret ? 'password' : 'text'} autoComplete="off"
                className="min-h-11 w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-base text-neutral-950 outline-none focus:border-neutral-950 focus:ring-2 focus:ring-neutral-950/20"
                value={question.options?.some(option => option.label === answers[question.id]) ? '' : answers[question.id] ?? ''}
                onChange={event => setAnswers(previous => ({ ...previous, [question.id]: event.target.value }))} />
            </label>
          ) : null}
        </fieldset>
      ))}
      {error ? <p role="alert" className="text-xs text-red-600">{error}</p> : null}
      <button type="submit" disabled={!complete || sending}
        className="min-h-11 rounded-full bg-neutral-950 px-5 py-2.5 text-sm font-semibold text-white outline-none focus-visible:ring-2 focus-visible:ring-neutral-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40">
        {sending ? 'Sending answer…' : 'Send answer'}
      </button>
    </form>
  );
}
