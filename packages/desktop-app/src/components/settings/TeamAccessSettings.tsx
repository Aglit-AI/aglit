import { useCallback, useEffect, useState } from 'react';

import type { components } from '@aglit-ai/types/generated/public-api-types';

import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

type Policy = components['schemas']['PublicApiTeamAccess'];
const client = createDesktopPublicApiClient();
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : 'Unable to update team access';
const inputStyle =
  'min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-[12px] text-slate-100';
const buttonStyle =
  'rounded-xl bg-sky-500 px-3 py-2 text-[12px] font-medium text-white disabled:opacity-50';
export function TeamAccessSettings({ teamId }: { teamId?: string }) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [pattern, setPattern] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!teamId) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      setPolicy(null);
      try {
        setPolicy(await client.invoke('/companies/teams/:teamId/access', { teamId }, { signal }));
      } catch (failure) {
        if (!signal?.aborted) setError(errorText(failure));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [teamId]
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  const mutate = async (
    action:
      | 'invite'
      | 'approve_invite'
      | 'reject_invite'
      | 'add_pattern'
      | 'remove_pattern'
      | 'revoke'
      | 'retry_invitation',
    value: string,
    requestId?: string
  ) => {
    if (!teamId || busy) return;
    setBusy(true);
    setError(null);
    try {
      setPolicy(
        await client.invoke('/companies/teams/:teamId/access', {
          teamId,
          action,
          value,
          ...(action === 'invite' && !policy?.canManage ? { reason: reason.trim() } : {}),
          ...(requestId ? { requestId } : {}),
        })
      );
      if (action === 'invite') {
        setEmail('');
        setReason('');
      }
      if (action === 'add_pattern') setPattern('');
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  if (!teamId)
    return (
      <p className="text-[12px] text-slate-400">This agent has no managed team access policy.</p>
    );
  if (loading) return <p className="text-[12px] text-slate-400">Loading team access…</p>;
  return (
    <div className="space-y-5 rounded-2xl bg-slate-950 p-4 text-[12px] text-slate-200">
      <div>
        <h2 className="text-[15px] font-semibold text-slate-50">Access</h2>
        <p className="mt-1 text-slate-400">
          Manage the emails allowed to use this team and invite someone new. Member requests need a reason and manager approval.
        </p>
      </div>
      {error && (
        <p role="alert" className="rounded-xl border border-amber-500/40 p-3 text-amber-200">
          {error}
        </p>
      )}
      {!policy && (
        <button type="button" className={buttonStyle} onClick={() => void load()}>
          Retry
        </button>
      )}
      {policy && (
        <>
          <p>
            {policy.teamName} · Manager: {policy.managerName} &lt;{policy.managerEmail}&gt;
          </p>
          <form
            className="flex flex-col gap-2"
            onSubmit={event => {
              event.preventDefault();
              void mutate('invite', email);
            }}
          >
            <input
              aria-label="Invite email"
              className={inputStyle}
              type="email"
              required
              value={email}
              onChange={event => setEmail(event.target.value)}
              placeholder="name@example.com"
              disabled={busy}
            />
            {!policy.canManage && (
              <label className="space-y-1">
                <span>Reason for adding this person (required)</span>
                <textarea
                  aria-label="Reason for invitation"
                  className={inputStyle}
                  required
                  maxLength={2000}
                  value={reason}
                  onChange={event => setReason(event.target.value)}
                  placeholder="Explain how this person will work with your team."
                  disabled={busy}
                />
              </label>
            )}
            <button
              type="submit"
              className={buttonStyle}
              disabled={busy || !email.trim() || (!policy.canManage && !reason.trim())}
            >
              {policy.canManage ? 'Send invitation' : 'Request invitation'}
            </button>
          </form>
          <p className="text-slate-400">
            {policy.canManage
              ? 'The manager sends a welcome email. New invitees gain access after clicking Accept. Delivery failures appear below.'
              : 'Your manager reviews your reason before a welcome invitation is sent or access is granted.'}
          </p>
          <p className="text-slate-400">Pending requests and recent decisions appear below.</p>
          <ul aria-label="Invitation requests" className="space-y-2">
            {(policy.invitationRequests ?? []).map(request => (
              <li key={request.id} className="rounded-xl border border-slate-700/60 p-3">
                <p className="break-all">
                  {request.email} · {request.status}
                </p>
                <p className="mt-1 text-slate-400">
                  Requested by {request.requesterName} ({request.requestedBy})
                </p>
                <p className="mt-2 whitespace-pre-wrap break-words">{request.reason}</p>
                {policy.canApprove && request.status === 'pending' && (
                  <div className="mt-3 flex gap-3">
                    <button
                      type="button"
                      className={buttonStyle}
                      disabled={busy}
                      onClick={() => void mutate('approve_invite', request.email, request.id)}
                    >
                      Approve invitation
                    </button>
                    <button
                      type="button"
                      className="text-rose-300"
                      disabled={busy}
                      onClick={() => void mutate('reject_invite', request.email, request.id)}
                    >
                      Reject request
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {policy.canManage && (
            <>
              <h3 className="font-semibold">Allowed emails and invitations</h3>
              <ul aria-label="Allowed emails and invitations" className="space-y-2">
                {policy.members.map(member => (
                  <li key={member.email} className="rounded-xl border border-slate-700/60 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 break-all">
                        {member.email}
                        <span className="ml-2 text-slate-400">
                          {member.role === 'team_admin' ? 'Team admin' : 'Member'} · {member.status}
                        </span>
                      </div>
                      {member.status !== 'revoked' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void mutate('revoke', member.email)}
                          className="text-rose-300"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                    {member.delivery && (
                      <p className="mt-1 text-slate-400">
                        Invitation:{' '}
                        {member.delivery === 'not_sent' ? 'Awaiting delivery' : member.delivery}
                      </p>
                    )}
                    {member.deliveryError && (
                      <p className="mt-1 text-amber-200">{member.deliveryError}</p>
                    )}
                    {member.delivery === 'failed' && member.status === 'pending' && (
                      <button
                        type="button"
                        className="mt-2 text-sky-300"
                        disabled={busy}
                        onClick={() => void mutate('retry_invitation', member.email)}
                      >
                        Retry invitation
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <div>
                <h3 className="font-semibold">Email whitelist</h3>
                <p className="mt-1 text-slate-400">
                  New patterns allow matching users to accept an invitation. Existing patterns
                  retain their original device access.
                </p>
              </div>
              <form
                className="flex gap-2"
                onSubmit={event => {
                  event.preventDefault();
                  void mutate('add_pattern', pattern);
                }}
              >
                <input
                  aria-label="Eligible email pattern"
                  className={inputStyle}
                  required
                  value={pattern}
                  onChange={event => setPattern(event.target.value)}
                  placeholder="*@example.com"
                  disabled={busy}
                />
                <button type="submit" className={buttonStyle} disabled={busy || !pattern.trim()}>
                  Add pattern
                </button>
              </form>
              <ul className="space-y-2">
                {policy.patterns.map(rule => (
                  <li
                    key={rule.id}
                    className="flex flex-wrap justify-between gap-2 rounded-xl border border-slate-700/60 p-3"
                  >
                    <span className="break-all">
                      {rule.pattern}{' '}
                      <span className="text-slate-400">
                        ·{' '}
                        {rule.grandfathered
                          ? `Existing access (${rule.deviceIds.length} devices)`
                          : 'Acceptance required'}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="text-rose-300"
                      disabled={busy}
                      onClick={() => void mutate('remove_pattern', rule.pattern)}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
