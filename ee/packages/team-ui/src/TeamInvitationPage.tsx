// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Users } from 'lucide-react';
import { PublicApiClientError } from '@aglit-ai/public-api-client';
import { buildNativeTeamInvitationUrl, buildEmployeeChatPath, isTeamRole, teamRoleDescription, teamRoleLabel } from '@aglit-ai/types';
import type { components } from '@aglit-ai/types/generated/public-api-types';

import { CompanyEmailLoginDialog } from '../../../../packages/runtime-ui/src/components/CompanyEmailLoginDialog';
import { createDesktopPublicApiClient, describeFailure } from '../../../../packages/runtime-ui/src/lib/publicApiClient';
import { reportActionFailure, reportLoadFailure } from '../../../../packages/runtime-ui/src/utils/failureLog';
import { clearPublicChatAuthSessionId, clearRemoteUserEmail } from '../../../../packages/runtime-ui/src/config/api-auth-storage';
import { buildRemoteWorkspaceHomepageLoginUrl } from '../../../../packages/runtime-ui/src/utils/remoteWorkspaceAuthRedirect';
import './team-invitation.css';

type Invitation = components['schemas']['PublicApiTeamInvitation'];
type Screen =
  | { kind: 'loading' | 'sign-in' | 'rejected' | 'unavailable' | 'error' }
  | { kind: 'invitation'; invitation: Invitation };

const client = createDesktopPublicApiClient();
const unavailable = (failure: unknown) => failure instanceof PublicApiClientError && failure.status === 403;

/** Both emailed invites and shared links resolve the same account-scoped invitation. */
export function TeamInvitationPage({ teamId }: { teamId: string }) {
  const [screen, setScreen] = useState<Screen>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  const load = useCallback(async (signal?: AbortSignal) => {
    const current = ++generation.current;
    setError(null);
    setScreen({ kind: 'loading' });
    try {
      const invitation = await client.invoke('/companies/teams/:teamId/invitation', { teamId }, { signal });
      if (!signal?.aborted && generation.current === current) setScreen({ kind: 'invitation', invitation });
    } catch (failure) {
      if (signal?.aborted || generation.current !== current) return;
      if (failure instanceof PublicApiClientError && failure.status === 401) { setScreen({ kind: 'sign-in' }); return; }
      reportLoadFailure({ what: 'team-invitation', reason: `team ${teamId}: ${describeFailure(failure)}` });
      setScreen({ kind: unavailable(failure) ? 'unavailable' : 'error' });
    }
  }, [teamId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => { generation.current++; controller.abort(); };
  }, [load]);

  const respond = async (accept: boolean) => {
    if (busy) return;
    const current = ++generation.current;
    setBusy(true);
    setError(null);
    try {
      if (accept) {
        if (screen.kind !== 'invitation') return;
        const invitation = await client.invoke('/companies/teams/:teamId/accept', { teamId, expectedRevision: screen.invitation.revision });
        if (generation.current === current) setScreen({ kind: 'invitation', invitation });
      } else {
        await client.invoke('/companies/teams/:teamId/reject', { teamId });
        if (generation.current === current) setScreen({ kind: 'rejected' });
      }
    } catch (failure) {
      if (generation.current !== current) return;
      reportActionFailure({ what: accept ? 'accept-team-invitation' : 'decline-team-invitation', reason: `team ${teamId}: ${describeFailure(failure)}` });
      if (failure instanceof PublicApiClientError && failure.status === 401) setScreen({ kind: 'sign-in' });
      else if (failure instanceof PublicApiClientError && failure.status === 409) {
        setBusy(false);
        await load();
        if (generation.current === current + 1) setError('The invitation changed. Review the role before accepting.');
      }
      else if (unavailable(failure)) setScreen({ kind: 'unavailable' });
      else setError(accept ? 'Couldn’t join the team. Try again.' : 'Couldn’t decline the invitation. Try again.');
    } finally {
      if (generation.current === current) setBusy(false);
    }
  };

  const switchAccount = async () => {
    ++generation.current;
    setBusy(true);
    setError(null);
    try {
      try { await client.invoke('/users/me/logout', {}); }
      catch (failure) {
        if (!(failure instanceof PublicApiClientError && failure.status === 401)) throw failure;
      }
      clearPublicChatAuthSessionId();
      clearRemoteUserEmail();
      window.location.replace('/invitations/' + encodeURIComponent(teamId));
    } catch (failure) {
      reportActionFailure({ what: 'switch-invitation-account', reason: `team ${teamId}: ${describeFailure(failure)}` });
      setError('Couldn’t switch accounts. Try again.');
      setBusy(false);
    }
  };

  const invite = screen.kind === 'invitation' ? screen.invitation : null;
  const joined = invite?.status === 'accepted';
  const loginUrl = new URL(buildRemoteWorkspaceHomepageLoginUrl(window.location.href));
  const signInWithGoogle = () => {
    loginUrl.searchParams.set('provider', 'google');
    window.location.assign(loginUrl.href);
  };
  const openAglit = invite?.conversation
    ? buildEmployeeChatPath(invite.conversation.employeeId, {
        deviceId: invite.conversation.deviceId, sessionId: invite.conversation.sessionId,
      })
    : '/';

  return <main className="team-invitation">
    <section className="team-invitation-card" aria-labelledby="invitation-heading">
      <header className="team-invitation-brand">
        <img src="/favicon.png" alt="" width="30" height="30" /> Aglit
      </header>
      <div className="team-invitation-content">
        {invite ? <>
          {!joined && <span className="team-invitation-icon"><Users aria-hidden="true" /></span>}
          <h1 id="invitation-heading" className={joined ? 'team-invitation-success' : undefined}>
            {joined && <span className="team-invitation-icon" aria-hidden="true"><Check size={20} /></span>}
            <span>{joined ? 'You’re on the team' : 'Join ' + invite.teamName}</span>
          </h1>
          {isTeamRole(invite.role)
            ? <p><strong>Your role · {teamRoleLabel[invite.role]}</strong><br />{teamRoleDescription[invite.role]}</p>
            : <p>Role unavailable. Refresh this page to check your role.</p>}
          {invite.administratorName && <div className="team-invitation-admin">
            <span className="team-invitation-avatar" aria-hidden="true">
              {invite.administratorName.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase()}
            </span>
            <div><strong>{invite.administratorName}</strong><small>Team admin</small></div>
          </div>}
          <div className="team-invitation-actions">
            {joined
              ? <a className="team-invitation-primary" href={openAglit}>{invite.conversation ? 'Continue with ' + invite.managerName : 'Open Aglit'}</a>
              : <button className="team-invitation-primary" type="button" disabled={busy || !isTeamRole(invite.role)} onClick={() => void respond(true)}>
                  {busy ? 'Please wait…' : !isTeamRole(invite.role) ? 'Role unavailable' : 'Join as ' + teamRoleLabel[invite.role]}
                </button>}
            {!joined && invite.canDecline &&
              <button className="team-invitation-text" type="button" disabled={busy} onClick={() => void respond(false)}>Decline invitation</button>}
          </div>
        </> : screen.kind === 'sign-in' ? <>
          <span className="team-invitation-icon"><Users aria-hidden="true" /></span>
          <h1 id="invitation-heading">You’re invited to a team</h1>
          <p>Sign in with an email address eligible for this invitation.</p>
          <CompanyEmailLoginDialog isOpen userGlobal embedded onGoogleSignIn={signInWithGoogle} onSuccess={() => void load()} />
          <a className="team-invitation-text" href={loginUrl.href}>Other sign-in options</a>
        </> : screen.kind === 'unavailable' ? <>
          <h1 id="invitation-heading">Invitation unavailable</h1>
          <p>This invitation isn’t available for your account. Try a different email or ask the team admin for access.</p>
        </> : screen.kind === 'rejected' ? <>
          <h1 id="invitation-heading">Invitation declined</h1>
          <p>You can close this page.</p>
        </> : screen.kind === 'error' ? <>
          <h1 id="invitation-heading">Couldn’t load the invitation</h1>
          <button className="team-invitation-primary" type="button" onClick={() => void load()}>Try again</button>
        </> : <h1 id="invitation-heading" role="status">Checking your invitation…</h1>}
        {error && <p className="team-invitation-error" role="alert">{error}</p>}
      </div>
      {screen.kind !== 'loading' && <footer className="team-invitation-footer">
        <a href={buildNativeTeamInvitationUrl(teamId)}>Open in the app <ArrowUpRight size={14} aria-hidden="true" /></a>
        {(screen.kind === 'invitation' || screen.kind === 'unavailable') &&
          <button className="team-invitation-text" type="button" disabled={busy} onClick={() => void switchAccount()}>Switch account</button>}
      </footer>}
    </section>
  </main>;
}
