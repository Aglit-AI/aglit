import { useEffect, useRef } from 'react';

export type CardAction = 'cancel' | 'reassign' | 'complete' | 'approve' | 'reject' | 'send' | 'remove-project';
/** What an action on a card is doing or did, in plain words that name the ticket. */
export type ActionOutcome = { action: CardAction; result: 'pending' | 'ok' | 'failed'; message: string; code?: string };

/** The machine code the runtime returned with a failure, when it is a plain identifier. */
export const failureCode = (code: unknown) =>
  typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(code) ? code : undefined;
export const actionFailure = (message: string, code?: unknown) =>
  Object.assign(new Error(message), { code: failureCode(code) });
/** Plain words for a request the receiving computer did not accept, with its code.
 * Null when the error is not such a refusal. `did` names the action: "the cancel". */
export const receiverFailure = (error: string | undefined, did: string) => {
  const match = /(?:^|: )([^:]{1,80}) did not accept the request \(HTTP \d+\) \[([a-z_]+)\](?:: ([\s\S]*))?$/.exec(error ?? '');
  if (!match) return null;
  const [, who, code, reason] = match;
  const why = code === 'receiver_approval_required'
    ? 'it asks for an approval on that computer, and a request sent from here has no chat to ask in'
    : reason?.trim() || 'it gave no reason';
  return actionFailure(`${who} did not accept ${did}: ${why}`, code);
};
export const failedOutcome = (action: CardAction, label: string, failure: unknown): ActionOutcome => ({
  action, result: 'failed', code: failureCode((failure as { code?: unknown } | null)?.code),
  message: `${label}: ${failure instanceof Error && failure.message ? failure.message : 'Could not complete the action.'}`,
});

/**
 * The line under a card's actions for their progress, result or error. Its two lines
 * of space are always reserved, so a message never moves the layout. It is a live
 * region with stable attributes, and every failure is also written to the console
 * as "[aglit-action-failed] {json}", so a tester driving the UI can read the outcome
 * without looking at the screen.
 */
export function ActionResultLine({ outcome, ticket, deviceId, className = '' }: {
  outcome?: ActionOutcome | null; ticket?: string; deviceId?: string; className?: string;
}) {
  const logged = useRef<ActionOutcome | null>(null);
  useEffect(() => {
    if (!outcome || outcome.result !== 'failed' || logged.current === outcome) return;
    logged.current = outcome;
    console.error('[aglit-action-failed] ' + JSON.stringify({
      action: outcome.action, ticket: ticket ?? null, deviceId: deviceId ?? null,
      code: outcome.code ?? null, message: outcome.message,
    }));
  }, [outcome, ticket, deviceId]);
  const failed = outcome?.result === 'failed';
  return <p role={failed ? 'alert' : 'status'} aria-live={failed ? 'assertive' : 'polite'} aria-atomic="true"
    title={outcome?.message || undefined} data-action-result-line=""
    data-action={outcome?.action} data-result={outcome?.result} data-ticket={ticket || undefined}
    data-error-code={failed ? outcome.code : undefined}
    className={`line-clamp-2 min-h-8 break-words text-xs leading-4 ${failed
      ? 'text-[var(--aglit-color-danger)]' : 'font-medium text-[var(--aglit-color-secondary)]'} ${className}`}>{outcome?.message ?? ''}</p>;
}
