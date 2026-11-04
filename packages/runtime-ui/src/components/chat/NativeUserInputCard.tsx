import { useState } from 'react';
import type { NativeUserInputAnswers, NativeUserInputRequest } from '@aglit-ai/types';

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
  const complete = request.questions.every(question => answers[question.id]?.trim());
  if (answered) return null;
  return (
    <form data-testid="native-user-input-card" className="chat-message-agent-bubble my-2 space-y-4 rounded-xl border p-3"
      onSubmit={event => {
        event.preventDefault();
        if (!complete || sending) return;
        setSending(true);
        setError('');
        void onAnswer(Object.fromEntries(request.questions.map(question =>
          [question.id, { answers: [answers[question.id].trim()] }]
        ))).then(() => setAnswered(true)).catch(reason => {
          setError(reason instanceof Error ? reason.message : 'Unable to send the answer.');
          setSending(false);
        });
      }}>
      {request.questions.map(question => (
        <fieldset key={question.id} disabled={sending} className="space-y-2">
          <legend className="text-xs font-semibold">{question.header}</legend>
          <p className="whitespace-pre-wrap text-sm">{question.question}</p>
          {question.options?.map(option => (
            <label key={option.label} className="flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm">
              <input type="radio" name={question.id} value={option.label}
                checked={answers[question.id] === option.label}
                onChange={() => setAnswers(previous => ({ ...previous, [question.id]: option.label }))} />
              <span><span className="font-medium">{option.label}</span>
                {option.description ? <span className="block text-xs opacity-70">{option.description}</span> : null}</span>
            </label>
          ))}
          {!question.options?.length || question.isOther ? (
            <label className="block space-y-1 text-xs">
              <span>{question.options?.length ? 'Other answer' : 'Your answer'}</span>
              <input type={question.isSecret ? 'password' : 'text'} autoComplete="off"
                className="w-full rounded-lg border bg-transparent px-3 py-2 text-sm"
                value={question.options?.some(option => option.label === answers[question.id]) ? '' : answers[question.id] ?? ''}
                onChange={event => setAnswers(previous => ({ ...previous, [question.id]: event.target.value }))} />
            </label>
          ) : null}
        </fieldset>
      ))}
      {error ? <p role="alert" className="text-xs text-red-600">{error}</p> : null}
      <button type="submit" disabled={!complete || sending}
        className="rounded-lg bg-neutral-950 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
        {sending ? 'Sending answer…' : 'Send answer'}
      </button>
    </form>
  );
}
