import { useCallback, useEffect, useRef, useState } from 'react';

import { PublicApiClientError } from '@aglit-ai/public-api-client';
import { buildNativeTeamInvitationUrl, buildEmployeeChatPath } from '@aglit-ai/types';
import type { components } from '@aglit-ai/types/generated/public-api-types';

import { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import { clearPublicChatAuthSessionId, clearRemoteUserEmail } from '../../config/api-auth-storage';
import { buildRemoteWorkspaceHomepageLoginUrl } from '../../utils/remoteWorkspaceAuthRedirect';

type Invitation = components['schemas']['PublicApiTeamInvitation'];
const client = createDesktopPublicApiClient();
/** User-global surface: accepting never requires permission to bootstrap the employee first. */
export function TeamInvitationPage({ teamId }: { teamId: string }) {
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [login, setLogin] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const requestRevision = ++revision.current;
      setBusy(true);
      setError(null);
      setInvitation(null);
      try {
        const result = await client.invoke('/companies/me/team-invitations', {}, { signal });
        if (signal?.aborted || requestRevision !== revision.current) return;
        setLogin(false);
        const match = result.invitations.find(entry => entry.teamId === teamId);
        setInvitation(match || null);
        if (!match)
          setError(
            'This email has no invitation for this team. Sign in with the email that received the invitation.'
          );
      } catch (failure) {
        if (signal?.aborted || requestRevision !== revision.current) return;
        if (failure instanceof PublicApiClientError && failure.status === 401) setLogin(true);
        else setError(failure instanceof Error ? failure.message : 'Unable to load invitation');
      } finally {
        if (!signal?.aborted && requestRevision === revision.current) setBusy(false);
      }
    },
    [teamId]
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  useEffect(() => {
    if (login) window.location.replace(buildRemoteWorkspaceHomepageLoginUrl(window.location.href));
  }, [login]);
  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      setInvitation(await client.invoke('/companies/teams/:teamId/accept', { teamId }));
    } catch (failure) {
      if (failure instanceof PublicApiClientError && failure.status === 401) {
        setInvitation(null);
        setLogin(true);
      } else {
        setError('Unable to accept your invitation. Please try accepting again.');
      }
    } finally {
      setBusy(false);
    }
  };
  const reject = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await client.invoke('/companies/teams/:teamId/reject', { teamId });
      setInvitation(null);
      setRejected(true);
    } catch { setError('Unable to reject your invitation. Please try again.'); }
    finally { setBusy(false); }
  };
  const switchAccount = async () => {
    ++revision.current;
    setBusy(true);
    setError(null);
    try {
      try {
        await client.invoke('/users/me/logout', {});
      } catch (failure) {
        if (!(failure instanceof PublicApiClientError && failure.status === 401)) throw failure;
      }
      clearPublicChatAuthSessionId();
      clearRemoteUserEmail();
      // A fresh document drops injected account credentials and retains only the team intent.
      window.location.replace(`/invitations/${encodeURIComponent(teamId)}`);
    } catch {
      setError('Unable to switch accounts. Please try again.');
      setBusy(false);
    }
  };
  const openInApp = (
    <>
      <p className="mb-3 text-sm">To access this team, you’ll need a one-time access code displayed on one of the team’s devices. Ask a team member with access to that device for the code.</p>
      <a className="block text-sm underline" href={buildNativeTeamInvitationUrl(teamId)}>
        Open in Aglit app
      </a>
    </>
  );
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f8f8f5] px-5 text-neutral-900">
      {login ? (
        <section className="w-full max-w-md space-y-5 rounded-3xl bg-white p-7 shadow-lg">
          <h1 className="text-2xl font-semibold">To accept this invite, login below</h1>
          <p className="text-sm text-neutral-600">Use the account that was invited. You can accept or reject after signing in.</p>
          <a className="block rounded-xl bg-neutral-900 px-4 py-3 text-center text-white" href={buildRemoteWorkspaceHomepageLoginUrl(window.location.href)}>Sign in</a>
          {openInApp}
        </section>
      ) : (
        <section className="w-full max-w-md rounded-3xl bg-white p-7 shadow-lg">
          <img src="/favicon.png" alt="Aglit" className="mb-5 h-11 w-11" />
          <div className="mb-5">{openInApp}</div>
          {invitation ? (
            <>
              <h1 className="text-2xl font-semibold">Meet {invitation.managerName}</h1>
              <p className="mt-3 text-neutral-600">
                Your manager and {invitation.teamName} can help with projects, sprints and recurring
                work.
              </p>
              {invitation.status === 'accepted' ? (
                <>
                  <p className="mt-5">You’re part of the team.</p>
                  <a
                    className="mt-5 block rounded-xl bg-neutral-900 px-4 py-3 text-center text-white"
                    href={
                      invitation.conversation
                        ? buildEmployeeChatPath(invitation.conversation.employeeId, { deviceId: invitation.conversation.deviceId, sessionId: invitation.conversation.sessionId })
                        : '/'
                    }
                  >
                    {invitation.conversation
                      ? `Continue with ${invitation.managerName}`
                      : 'Open Aglit'}
                  </a>
                </>
              ) : (
                <><button
                  type="button"
                  disabled={busy}
                  onClick={() => void accept()}
                  className="mt-5 w-full rounded-xl bg-neutral-900 px-4 py-3 text-white disabled:opacity-50"
                >
                  {busy ? 'Please wait…' : 'Accept invitation'}
                </button>
                {invitation.canDecline && <button type="button" disabled={busy} onClick={() => void reject()} className="mt-3 w-full rounded-xl border border-neutral-300 px-4 py-3 disabled:opacity-50">Reject invitation</button>}</>
              )}
            </>
          ) : rejected ? <p role="status">Invitation rejected.</p> : busy ? (
            <p>Loading invitation…</p>
          ) : null}
          {error && (
            <p role="alert" className="mt-4 text-sm text-red-700">
              {error}
            </p>
          )}
          <button type="button" disabled={busy} className="mt-5 text-sm underline disabled:opacity-50"
            onClick={() => void switchAccount()}>
            Switch account
          </button>
        </section>
      )}
    </main>
  );
}
