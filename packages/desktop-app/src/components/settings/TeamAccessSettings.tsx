import { useCallback, useEffect, useState } from 'react';

import type { components } from '@aglit-ai/types/generated/public-api-types';

import { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import { TeamVoiceSettings } from './TeamVoiceSettings';

type Policy = components['schemas']['PublicApiTeamAccess'];
const client = createDesktopPublicApiClient();
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : 'Unable to update team access';
const inputStyle =
  'block w-full min-w-0 rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-400 focus:outline-none focus:ring-2 focus:ring-neutral-100 disabled:opacity-50';
const buttonStyle =
  'inline-flex items-center justify-center rounded-xl bg-neutral-950 px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40';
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
      <p className="text-xs text-neutral-500">This agent has no managed team access policy.</p>
    );
  if (loading) return <p className="text-xs text-neutral-500">Loading team access…</p>;
  return (
    <div className="space-y-5 rounded-2xl border border-neutral-200 bg-white p-4 text-xs leading-5 text-neutral-800 shadow-sm sm:p-5">
      <div>
        <h2 className="text-sm font-semibold text-neutral-950">Access</h2>
        <p className="mt-1 text-neutral-500">
          Manage the emails allowed to use this team and invite someone new. Member requests need a
          reason and manager approval.
        </p>
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-800"
        >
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
          <p className="break-words rounded-xl bg-neutral-50 px-3 py-2 text-neutral-600">
            {policy.teamName} · Manager: {policy.managerName} &lt;
            {policy.managerEmail}&gt;
          </p>
          <TeamVoiceSettings key={teamId} teamId={teamId} />
          <form
            className="flex flex-col gap-3"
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
              <label className="flex flex-col gap-1.5">
                <span className="font-medium text-neutral-700">
                  Reason for adding this person (required)
                </span>
                <textarea
                  aria-label="Reason for invitation"
                  className={`${inputStyle} min-h-24 resize-y`}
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
          <p className="text-neutral-500">
            {policy.canManage
              ? 'The manager sends a welcome email. New invitees gain access after clicking Accept. Delivery failures appear below.'
              : 'Your manager reviews your reason before a welcome invitation is sent or access is granted.'}
          </p>
          <p className="text-neutral-500">Pending requests and recent decisions appear below.</p>
          <ul aria-label="Invitation requests" className="space-y-2">
            {(policy.invitationRequests ?? []).map(request => (
              <li
                key={request.id}
                className="rounded-xl border border-neutral-200 bg-neutral-50 p-3"
              >
                <p className="break-words font-medium text-neutral-900">
                  {request.email} · {request.status}
                </p>
                <p className="mt-1 break-words text-neutral-500">
                  Requested by {request.requesterName} ({request.requestedBy})
                </p>
                <p className="mt-2 whitespace-pre-wrap break-words">{request.reason}</p>
                {policy.canApprove && request.status === 'pending' && (
                  <div className="mt-3 flex flex-wrap items-center gap-3">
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
                      className="text-red-600 hover:text-red-700 disabled:opacity-40"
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
          {(policy.canViewMembers ?? policy.canManage) && (
            <>
              <h3 className="font-semibold">Allowed emails and invitations</h3>
              <ul aria-label="Allowed emails and invitations" className="space-y-2">
                {policy.members.map(member => (
                  <li
                    key={member.email}
                    className="rounded-xl border border-neutral-200 bg-neutral-50 p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 break-all">
                        {member.email}
                        <span className="ml-2 text-neutral-500">
                          {member.role === 'team_admin' ? 'Team admin' : 'Member'} · {member.status}
                        </span>
                      </div>
                      {policy.canManage && member.status !== 'revoked' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void mutate('revoke', member.email)}
                          className="text-red-600 hover:text-red-700 disabled:opacity-40"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                    {member.delivery && (
                      <p className="mt-1 text-neutral-500">
                        Invitation:{' '}
                        {member.delivery === 'not_sent' ? 'Awaiting delivery' : member.delivery}
                      </p>
                    )}
                    {member.deliveryError && (
                      <p className="mt-1 break-words text-amber-800">{member.deliveryError}</p>
                    )}
                    {policy.canManage &&
                      member.delivery === 'failed' &&
                      member.status === 'pending' && (
                        <button
                          type="button"
                          className="mt-2 font-medium text-neutral-900 underline underline-offset-4 disabled:opacity-40"
                          disabled={busy}
                          onClick={() => void mutate('retry_invitation', member.email)}
                        >
                          Retry invitation
                        </button>
                      )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {policy.canManage && (
            <>
              <div>
                <h3 className="font-semibold">Email whitelist</h3>
                <p className="mt-1 text-neutral-500">
                  New patterns allow matching users to accept an invitation. Existing patterns
                  retain their original device access.
                </p>
              </div>
              <form
                className="flex flex-col gap-2 sm:flex-row sm:items-start"
                onSubmit={event => {
                  event.preventDefault();
                  void mutate('add_pattern', pattern);
                }}
              >
                <input
                  aria-label="Eligible email pattern"
                  className={`${inputStyle} flex-1`}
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
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-neutral-50 p-3"
                  >
                    <span className="break-all">
                      {rule.pattern}{' '}
                      <span className="text-neutral-500">
                        ·{' '}
                        {rule.grandfathered
                          ? `Existing access (${rule.deviceIds.length} devices)`
                          : 'Acceptance required'}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="text-red-600 hover:text-red-700 disabled:opacity-40"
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
