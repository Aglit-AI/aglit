import { useSyncExternalStore } from 'react';
import type { RuntimeApi } from '@aglit-ai/types';

import { reportActionFailure } from '../../utils/failureLog';

/**
 * What this window knows about each approval request it has decided or is deciding,
 * kept for the life of the page and keyed by the request id.
 *
 * It is display state only: it never approves anything. It exists so that
 *  - a decision still on its way shows "Approving…" on every card of that request
 *    (Notifications and the chat), even after Notifications is closed and reopened;
 *  - the same decision is never sent twice while one is on its way;
 *  - a request this window has seen decided is not listed as pending again from an
 *    older or unverified inventory.
 */
export type ApprovalDecision = {
  action: 'approve' | 'reject';
  state: 'sending' | 'decided' | 'failed';
  /** The final state to show, e.g. "Approved" or "Already approved." */
  label?: string;
  /** Why the last attempt failed. */
  error?: string;
};
type Result = RuntimeApi.ApprovalOversightDecisionResult;
type RequestIds = { id: string; deviceId?: string | null; employeeId?: string | null; sessionId?: string | null };

const decisions = new Map<string, ApprovalDecision>();
const sending = new Map<string, Promise<Result>>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const isApprovalDecided = (id: string | undefined) => Boolean(id && decisions.get(id)?.state === 'decided');

/** This request's decision in this window, if any; re-renders when it changes. */
export function useApprovalDecision(id: string | undefined): ApprovalDecision | undefined {
  return useSyncExternalStore(subscribe, () => (id ? decisions.get(id) : undefined), () => undefined);
}

/** Changes whenever any decision changes, for lists that filter by `isApprovalDecided`. */
export function useApprovalDecisionsVersion(): number {
  return useSyncExternalStore(subscribe, () => version, () => 0);
}

/**
 * Send one decision and track it. A second call for a request whose decision is on its
 * way joins that send; one for a request already decided here answers `already_resolved`
 * without contacting the computer. A failure is written to the shared failure log and
 * kept for the card's error line; the request stays pending and can be decided again.
 */
export function sendApprovalDecision(
  request: RequestIds, action: 'approve' | 'reject', send: () => Promise<Result>,
): Promise<Result> {
  const { id } = request;
  const onItsWay = sending.get(id);
  if (onItsWay) return onItsWay;
  if (isApprovalDecided(id)) return Promise.resolve({ id, status: 'already_resolved' });
  const startedAt = Date.now();
  const fail = (reason: string) => {
    decisions.set(id, { action, state: 'failed', error: reason });
    reportActionFailure({
      what: action === 'approve' ? 'approve-request' : 'reject-request', reason, waitedMs: Date.now() - startedAt,
      deviceId: request.deviceId, employeeId: request.employeeId, sessionId: request.sessionId,
    });
  };
  decisions.set(id, { action, state: 'sending' });
  changed();
  const promise = (async () => {
    try {
      const outcome = await send();
      if (outcome.id !== id) fail('The approval response did not match this request.');
      else if (outcome.status === 'approved' || outcome.status === 'rejected') {
        decisions.set(id, { action, state: 'decided', label: outcome.status === 'approved' ? 'Approved' : 'Rejected' });
      } else if (outcome.status === 'already_resolved') {
        decisions.set(id, { action, state: 'decided', label: outcome.message?.trim() || 'Already decided' });
      } else fail(outcome.message?.trim() || 'The request could not be resolved.');
      return outcome;
    } catch (error) {
      fail(error instanceof Error && error.message ? error.message : 'The decision did not reach the computer.');
      throw error;
    } finally {
      sending.delete(id);
      changed();
    }
  })();
  sending.set(id, promise);
  return promise;
}
