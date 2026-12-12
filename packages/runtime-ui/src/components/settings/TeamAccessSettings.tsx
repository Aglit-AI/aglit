import { getPublicAppOrigin } from '../../config/service-endpoints';
import { useCallback, useEffect, useState } from 'react';

import { DEFAULT_INVITE_ROLE, TEAM_ROLES, isTeamRole, teamRoleDescription, teamRoleLabel, type TeamRole } from '@aglit-ai/types';
import type { components } from '@aglit-ai/types/generated/public-api-types';

import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

type Policy = components['schemas']['PublicApiTeamAccess'];
const client = createDesktopPublicApiClient();
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : 'Unable to update team access';
const inputStyle =
  'block w-full min-w-0 rounded-xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-3 py-2.5 text-xs text-[var(--aglit-color-text)] placeholder:text-[var(--aglit-color-secondary)] focus:border-[var(--aglit-color-focus)] focus:outline-none focus:ring-2 focus:ring-[var(--aglit-color-border)] disabled:opacity-50';
const buttonStyle =
  'inline-flex items-center justify-center rounded-xl bg-[var(--aglit-color-primary)] px-4 py-2.5 text-xs font-medium text-[var(--aglit-color-on-primary)] transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40';
function InvitationRoleField({ role, disabled, onChange }: {
  role: TeamRole;
  disabled: boolean;
  onChange: (role: TeamRole) => void;
}) {
  return (
    <label className="flex w-full flex-col gap-1.5">
      <span className="font-medium">Invitation role</span>
      <select className={inputStyle} value={role} disabled={disabled}
        onChange={event => { if (isTeamRole(event.target.value)) onChange(event.target.value); }}>
        {TEAM_ROLES.map(value => <option key={value} value={value}>{teamRoleLabel[value]}</option>)}
      </select>
      <span aria-live="polite">{teamRoleDescription[role]}</span>
    </label>
  );
}

export function TeamAccessSettings({ teamId }: { teamId?: string }) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<TeamRole>(DEFAULT_INVITE_ROLE);
  const [requestRoles, setRequestRoles] = useState<Record<string, TeamRole>>({});
  const [reason, setReason] = useState('');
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
    setRole(DEFAULT_INVITE_ROLE);
    setRequestRoles({});
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  const mutate = async (
    action:
      | 'invite'
      | 'approve_invite'
      | 'reject_invite'
      | 'revoke'
      | 'retry_invitation',
    value: string,
    requestId?: string
  ) => {
    if (!teamId || busy) return;
    const grant = action === 'invite' && policy?.canManage ? role :
      action === 'approve_invite' && requestId && policy?.canApprove ? requestRoles[requestId] ?? DEFAULT_INVITE_ROLE : undefined;
    if (grant === 'team_admin' && !window.confirm('Invite ' + value + ' as Admin? ' + teamRoleDescription.team_admin)) return;
    setBusy(true);
    setError(null);
    try {
      setPolicy(
        await client.invoke('/companies/teams/:teamId/access', {
          teamId,
          action,
          value,
          ...(action === 'invite' && !policy?.canManage ? { reason: reason.trim() } : {}),
          ...(grant ? { role: grant } : {}),
          ...(requestId ? { requestId } : {}),
        })
      );
      if (action === 'invite') {
        setRole(DEFAULT_INVITE_ROLE);
        setEmail('');
        setReason('');
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  if (!teamId)
    return (
      <p className="text-xs text-[var(--aglit-color-secondary)]">This agent has no managed team access policy.</p>
    );
  if (loading) return <p className="text-xs text-[var(--aglit-color-secondary)]">Loading team access…</p>;
  return (
    <div className="space-y-5 rounded-2xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] p-4 text-xs leading-5 text-[var(--aglit-color-text)] shadow-sm sm:p-5">
      <div>
        <h2 className="text-sm font-semibold text-[var(--aglit-color-text)]">Access</h2>
        <p className="mt-1 text-[var(--aglit-color-secondary)]">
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
          <p className="break-words rounded-xl bg-[var(--aglit-color-raised)] px-3 py-2 text-[var(--aglit-color-secondary)]">
            {policy.teamName} · Manager: {policy.managerName} &lt;
            {policy.managerEmail}&gt;
          </p>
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
              placeholder="Email address"
              disabled={busy}
            />
            {policy.canManage && <InvitationRoleField role={role} onChange={setRole} disabled={busy} />}
            {!policy.canManage && (
              <label className="flex flex-col gap-1.5">
                <span className="font-medium text-[var(--aglit-color-text)]">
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
              {policy.canManage ? 'Invite as ' + teamRoleLabel[role] : 'Request invitation'}
            </button>
          </form>
          <p className="text-[var(--aglit-color-secondary)]">
            {policy.canManage
              ? (policy.emailDeliveryAvailable
                ? 'Invitees receive an email and can accept or reject in Notifications → For You after signing in.'
                : 'Invitees can accept or reject in Notifications → For You after signing in. Email delivery is not configured.')
              : 'Your manager reviews your reason before a welcome invitation is sent or access is granted.'}
          </p>
          <p className="text-[var(--aglit-color-secondary)]">Pending requests and recent decisions appear below.</p>
          <ul aria-label="Invitation requests" className="space-y-2">
            {(policy.invitationRequests ?? []).map(request => (
              <li
                key={request.id}
                className="rounded-xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] p-3"
              >
                <p className="break-words font-medium text-[var(--aglit-color-text)]">
                  {request.email} · {request.status}
                </p>
                <p className="mt-1 break-words text-[var(--aglit-color-secondary)]">
                  Requested by {request.requesterName} ({request.requestedBy})
                </p>
                <p className="mt-2 whitespace-pre-wrap break-words">{request.reason}</p>
                {policy.canApprove && request.status === 'pending' && (
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <InvitationRoleField role={requestRoles[request.id] ?? DEFAULT_INVITE_ROLE} disabled={busy}
                      onChange={value => setRequestRoles(previous => ({ ...previous, [request.id]: value }))} />
                    <button
                      type="button"
                      className={buttonStyle}
                      disabled={busy}
                      onClick={() => void mutate('approve_invite', request.email, request.id)}
                    >
                      Approve as {teamRoleLabel[requestRoles[request.id] ?? DEFAULT_INVITE_ROLE]}
                    </button>
                    <button
                      type="button"
                      className="text-[var(--aglit-color-danger)] hover:text-[var(--aglit-color-danger)] disabled:opacity-40"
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
                    className="rounded-xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 break-all">
                        {member.email}
                        <span className="ml-2 text-[var(--aglit-color-secondary)]">
                          {teamRoleLabel[member.role] ?? 'Role unavailable'} · {member.status}
                        </span>
                      </div>
                      {policy.canManage && member.status !== 'revoked' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void mutate('revoke', member.email)}
                          className="text-[var(--aglit-color-danger)] hover:text-[var(--aglit-color-danger)] disabled:opacity-40"
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                    {policy.emailDeliveryAvailable && member.delivery && (
                      <p className="mt-1 text-[var(--aglit-color-secondary)]">
                        Invitation:{' '}
                        {member.delivery === 'not_sent' ? 'Awaiting delivery' : member.delivery}
                      </p>
                    )}
                    {policy.emailDeliveryAvailable && member.deliveryError && (
                      <p className="mt-1 break-words text-amber-800">{member.deliveryError}</p>
                    )}
                    {policy.canManage && policy.emailDeliveryAvailable &&
                      member.delivery === 'failed' &&
                      member.status === 'pending' && (
                        <button
                          type="button"
                          className="mt-2 font-medium text-[var(--aglit-color-text)] underline underline-offset-4 disabled:opacity-40"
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
            <p className="text-[var(--aglit-color-secondary)]">
              Manage team membership and retire old email rules in{' '}
              <a href={`${getPublicAppOrigin()}/?settings=teams`} target="_blank" rel="noopener noreferrer"
                className="font-medium text-[var(--aglit-color-text)] underline underline-offset-4">Team management</a>.
              New team members require an explicit invitation.
            </p>
          )}
        </>
      )}
    </div>
  );
}
