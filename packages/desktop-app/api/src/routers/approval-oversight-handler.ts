import type { Request, Response } from 'express';
import { isHighRiskScore } from '@aglit-ai/runtime-api/provider/approval-policy';
import type { RuntimeApi, SessionPausedAction } from '@aglit-ai/types';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { projectApprovalOversight } from '../services/task/approval-oversight-projection';

type Scope = NonNullable<RemoteAccessRequest['authorizedApprovalOversight']>;
const HELD_APPROVAL_MESSAGE = 'This task or chat is on hold. Open the original chat to review it.';
const DISCONNECTED_APPROVAL_MESSAGE = 'This tool call ended. Open the original chat to reject the old request and ask for a new one.';
export interface OversightSnapshot {
  context: RuntimeApi.ApprovalOversightContext;
  actions: SessionPausedAction[];
  hold: boolean;
  awaitingReplyAt?: string;
}

export async function approvalOversightDecisionBlock(scope: Scope, snapshot: OversightSnapshot): Promise<string | undefined> {
  if (!await scope.canAccessSession()) return 'You no longer have access to this approval in Notifications.';
  return snapshot.hold ? HELD_APPROVAL_MESSAGE : undefined;
}

export function createApprovalOversightHandlers(deps: {
  read: (scope: Scope) => Promise<OversightSnapshot>;
  audit: (scope: Scope, id: string, action: 'approve' | 'reject') => Promise<void>;
  confirm: (scope: Scope, id: string, action: 'approve' | 'reject') => Promise<boolean>;
  decide: (scope: Scope, id: string, action: 'approve' | 'reject', reason?: string) => Promise<boolean>;
  /** Read-only: the decision already recorded for this request, in words, if any. */
  recorded?: (scope: Scope, id: string) => Promise<string | undefined>;
}) {
  const scopeFor = (req: Request): Scope | undefined => {
    const scope = (req as RemoteAccessRequest).authorizedApprovalOversight;
    if (!scope || scope.sessionId !== req.params.sessionId) return undefined;
    return scope;
  };
  const checkedRead = async (scope: Scope) => {
    const snapshot = await deps.read(scope);
    for (const key of ['employeeId', 'sessionId', 'deviceId'] as const) {
      if (snapshot.context[key] !== scope[key]) throw new Error('Original scope changed');
    }
    return snapshot;
  };
  return {
    inventory: async (req: Request, res: Response) => {
      const scope = scopeFor(req);
      if (!scope) return res.status(403).json({ error: 'Authorized original scope required' });
      try {
        const snapshot = await checkedRead(scope);
        if (!await scope.canAccessSession()) return res.status(403).json({ error: 'Approval session access denied' });
        const denialReason = snapshot.hold ? HELD_APPROVAL_MESSAGE : undefined;
        const canApprove = !snapshot.hold;
        const items = projectApprovalOversight(snapshot.context, snapshot.actions, {
          eligibility: action => {
            if (action.executionDisconnected) {
              return { canApprove: false, denialReason: denialReason ?? DISCONNECTED_APPROVAL_MESSAGE };
            }
            return {
              canApprove,
              canBatchApprove:
                canApprove &&
                typeof action.riskScore === 'number' &&
                action.riskScore >= 0 &&
                !isHighRiskScore(action.riskScore) &&
                action.tool?.name === 'p1_file' &&
                ['view', 'patch', 'update', 'session_write'].includes(action.tool.arguments.action),
              ...(denialReason ? { denialReason } : {}),
            };
          },
          sanitizedReason: action =>
            typeof action.approvalRequest === 'string'
              ? action.approvalRequest
              : typeof action.message === 'string'
                ? action.message
                : '',
        });
        if (snapshot.awaitingReplyAt && !items.some(item => item.kind === 'clarification')) {
          const requestedAt = snapshot.awaitingReplyAt;
          items.push({ ...snapshot.context, kind: 'reply', id: `reply:${requestedAt}`, requestedAt });
        }
        return res.json({ items });
      } catch {
        return res.status(403).json({ error: 'Original inventory unavailable' });
      }
    },
    decision: async (req: Request, res: Response) => {
      const scope = scopeFor(req);
      if (!scope) return res.status(403).json({ error: 'Authorized original scope required' });
      const body = req.body;
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some(key => !['id', 'action', 'reason'].includes(key)) ||
        typeof body.id !== 'string' ||
        !body.id.trim() ||
        !['approve', 'reject'].includes(body.action) ||
        (body.reason !== undefined &&
          (body.action !== 'reject' || typeof body.reason !== 'string' || body.reason.length > 2000))
      ) {
        return res.status(400).json({ error: 'Exact individual decision required' });
      }
      const { id, action, reason } = body as { id: string; action: 'approve' | 'reject'; reason?: string };
      const time = (value: Date) => (value instanceof Date ? value.getTime() : Date.parse(value));
      const sameRequest = (current: SessionPausedAction, original: SessionPausedAction) =>
        current.type === original.type && time(current.createdAt) === time(original.createdAt);
      const outcome = (
        status: RuntimeApi.ApprovalOversightDecisionResult['status'],
        message?: string
      ) => res.json({ id, status, ...(message ? { message } : {}) });
      const recorded = async () => {
        try { return await scope.canAccessSession() ? await deps.recorded?.(scope, id) : undefined; } catch { return undefined; }
      };
      // A decision for a request that is already decided is a no-op: nothing is consumed,
      // confirmed or run again; the reply names the decision that stands.
      const alreadyResolved = async () => outcome('already_resolved', await recorded());
      const stillPending = async () => (await checkedRead(scope)).actions.some(row =>
        row.id === id && row.employeeId === scope.employeeId && row.sessionId === scope.sessionId &&
        row.status === 'pending');
      let authorized = false;
      try {
        let snapshot = await checkedRead(scope);
        let blocked = await approvalOversightDecisionBlock(scope, snapshot);
        if (blocked) return outcome('denied', blocked);
        const original = snapshot.actions.find(
          row => row.id === id && row.employeeId === scope.employeeId && row.sessionId === scope.sessionId
        );
        authorized = true;
        if (!original || original.status !== 'pending') return alreadyResolved();
        if (original.type === 'manual')
          return outcome('denied', 'Answer the original question in its chat.');
        if (action === 'approve' && original.executionDisconnected)
          return outcome('denied', DISCONNECTED_APPROVAL_MESSAGE);
        await deps.audit(scope, id, action);
        // Do not prompt for a request whose authorization changed during audit.
        snapshot = await checkedRead(scope);
        blocked = await approvalOversightDecisionBlock(scope, snapshot);
        if (blocked) return outcome('denied', blocked);
        const beforeConfirmation = snapshot.actions.find(
          row => row.id === id && row.employeeId === scope.employeeId && row.sessionId === scope.sessionId
        );
        if (!beforeConfirmation || beforeConfirmation.status !== 'pending')
          return alreadyResolved();
        if (!sameRequest(beforeConfirmation, original))
          return outcome('denied', 'Original request changed. Refresh before deciding.');
        if (!(await deps.confirm(scope, id, action)))
          return outcome('denied', 'Native confirmation is required.');
        // A hold, stale request or scope change while writing the audit must not be consumed.
        snapshot = await checkedRead(scope);
        blocked = await approvalOversightDecisionBlock(scope, snapshot);
        if (blocked) return outcome('denied', blocked);
        const current = snapshot.actions.find(
          row => row.id === id && row.employeeId === scope.employeeId && row.sessionId === scope.sessionId
        );
        if (!current || current.status !== 'pending') return alreadyResolved();
        if (!sameRequest(current, original))
          return outcome('denied', 'Original request changed. Refresh before deciding.');
        const resolved = await deps.decide(scope, id, action, reason?.trim());
        // Another decision won the race between the last check and this one.
        if (!resolved && !(await stillPending())) {
          const decision = await recorded();
          if (decision) return outcome('already_resolved', decision);
        }
        return outcome(
          resolved ? (action === 'approve' ? 'approved' : 'rejected') : 'failed',
          resolved ? undefined : 'Native decision remains pending.'
        );
      } catch {
        // The original resolver refuses a request it no longer holds. When this person may
        // decide here and a decision is on record, say so instead of reporting a failure.
        if (authorized) {
          try {
            const decision = (await stillPending()) ? undefined : await recorded();
            if (decision) return outcome('already_resolved', decision);
          } catch {
            // Fall through to the unverified failure below.
          }
        }
        return outcome(
          'failed',
          'Native decision could not be verified. Refresh the original request.'
        );
      }
    },
  };
}
