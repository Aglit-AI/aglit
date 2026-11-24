import { useEffect, useState } from 'react';
import type { components, operations } from '@aglit-ai/types/generated/public-api-types';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

type Device = components['schemas']['PublicApiRemoteDesktopDevice'];
type DeviceState = { status: 'loading' | 'error' } | { status: 'ready'; devices: Device[] };
type AccountSession = operations['get_api_users_me_sessions']['responses'][200]['content']['application/json']['sessions'][number];
type SessionState = { status: 'loading' | 'error' } | { status: 'ready'; sessions: AccountSession[]; bulkSignOutAvailable: boolean };
type SignOutSelection = { scope: 'others' } | { scope: 'session'; sessionId: string };

const platformNames: Record<NonNullable<Device['platform']>, string> = {
  mac: 'macOS', win: 'Windows', linux: 'Linux', ios: 'iOS', android: 'Android',
};

export function AccountSecuritySettings({ onSignOut }: { onSignOut: () => Promise<void> }) {
  const [state, setState] = useState<DeviceState>({ status: 'loading' });
  const [requestVersion, setRequestVersion] = useState(0);
  const [sessionState, setSessionState] = useState<SessionState>({ status: 'loading' });
  const [sessionRequestVersion, setSessionRequestVersion] = useState(0);
  const [confirmation, setConfirmation] = useState<SignOutSelection | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutMessage, setSignOutMessage] = useState('');

  const signOutSessions = async (selection: SignOutSelection, current = false) => {
    setSigningOut(true);
    setSignOutMessage('');
    try {
      if (current) {
        await onSignOut();
      } else {
        const result = await createDesktopPublicApiClient().invoke('/users/me/sessions/logout', selection.scope === 'others'
          ? { scope: 'others' }
          : { targetSessionId: selection.sessionId });
        if (!result.success) throw new Error('Session revocation unavailable');
        setSessionState(state => state.status === 'ready'
          ? { ...state, sessions: state.sessions.filter(entry => selection.scope === 'others' ? entry.current : entry.sessionId !== selection.sessionId) }
          : state);
        setSessionRequestVersion(version => version + 1);
        setSignOutMessage(selection.scope === 'others' ? 'Other sessions signed out.' : 'Session signed out.');
      }
      setConfirmation(null);
    } catch {
      setSignOutMessage(selection.scope === 'others' ? 'Couldn’t sign out other sessions. Try again.' : 'Couldn’t sign out this session. Try again.');
    } finally {
      setSigningOut(false);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const client = createDesktopPublicApiClient();
        const result = await client.invoke('/users/me/sessions', {}, { signal: controller.signal });
        if (!Array.isArray(result.sessions)) throw new Error('Session inventory unavailable');
        if (!controller.signal.aborted) setSessionState({
          status: 'ready', sessions: result.sessions, bulkSignOutAvailable: result.bulkSignOutAvailable === true,
        });
      } catch {
        if (!controller.signal.aborted) setSessionState({ status: 'error' });
      }
    };
    void load();
    return () => controller.abort();
  }, [sessionRequestVersion]);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const client = createDesktopPublicApiClient();
        const result = await client.invoke('/users/me/devices', {}, { signal: controller.signal });
        if (result.success !== true || !Array.isArray(result.devices)) throw new Error('Device inventory unavailable');
        const devices = (result.devices as Device[]).filter(device =>
          device.registrationType === 'personal' && device.enabled === true && !device.localOnly
        );
        if (!controller.signal.aborted) setState({ status: 'ready', devices });
      } catch {
        if (!controller.signal.aborted) setState({ status: 'error' });
      }
    };
    void load();
    return () => controller.abort();
  }, [requestVersion]);

  return <div className="space-y-6">
    <section aria-label="Active sign-ins">
      <h3 className="text-sm font-semibold">Active sign-ins</h3>
      <p className="mt-1 text-sm text-neutral-600">This list shows sign-ins we can identify. Older sessions appear after they reconnect if we can identify them.</p>
      {sessionState.status === 'ready' && (sessionState.bulkSignOutAvailable
        ? <div className="mt-3 space-y-2">
          {confirmation?.scope === 'others' ? <>
            <p className="text-sm">This signs out other sessions, including ones not listed. This device stays signed in.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={signingOut} className="min-h-11 rounded-lg border border-red-300 px-3 text-sm text-red-700 focus-visible:ring-2" onClick={() => void signOutSessions({ scope: 'others' })}>
                {signingOut ? 'Signing out…' : 'Confirm sign out all others'}
              </button>
              <button type="button" disabled={signingOut} className="min-h-11 rounded-lg px-3 text-sm focus-visible:ring-2" onClick={() => setConfirmation(null)}>Cancel</button>
            </div>
          </> : <button type="button" disabled={signingOut} className="min-h-11 rounded-lg border px-3 text-sm focus-visible:ring-2" onClick={() => setConfirmation({ scope: 'others' })}>
            Sign out all other sessions
          </button>}
        </div>
        : <p className="mt-2 text-sm text-neutral-600">Signing out all other sessions isn’t available from this sign-in.</p>)}
      {signOutMessage && <p className="mt-2 text-sm" role="status">{signOutMessage}</p>}
      {sessionState.status === 'loading' && <p role="status" className="mt-3 text-sm">Loading sign-ins…</p>}
      {sessionState.status === 'error' && <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <p role="alert">Couldn’t load sign-ins.</p>
        <button type="button" className="min-h-11 rounded-lg border px-3 focus-visible:ring-2" onClick={() => {
          setSessionState({ status: 'loading' });
          setSessionRequestVersion(version => version + 1);
        }}>Retry</button>
      </div>}
      {sessionState.status === 'ready' && (sessionState.sessions.length === 0
        ? <p className="mt-3 text-sm">No sign-ins have been observed yet.</p>
        : <ul className="mt-3 divide-y divide-neutral-200 rounded-xl border border-neutral-200">
          {sessionState.sessions.map(session => <li key={session.sessionId} className="min-w-0 space-y-1 p-3 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="break-words font-medium">{session.deviceName || session.app || 'Unknown device'}</span>
              {session.current && <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-700">This device</span>}
            </div>
            <p className="break-words text-neutral-600">{[session.app, session.platform, session.approximateLocation, session.ipAddress].filter(Boolean).join(' · ')}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-neutral-600">
              <span>Signed in: <time dateTime={session.createdAt}>{new Date(session.createdAt).toLocaleString()}</time></span>
              <span>Last active: <time dateTime={session.lastActivityAt}>{new Date(session.lastActivityAt).toLocaleString()}</time></span>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              {confirmation?.scope === 'session' && confirmation.sessionId === session.sessionId ? <>
                <button type="button" disabled={signingOut} className="min-h-11 rounded-lg border border-red-300 px-3 text-red-700 focus-visible:ring-2" onClick={() => void signOutSessions(confirmation, session.current)}>
                  {signingOut ? 'Signing out…' : 'Confirm sign out'}
                </button>
                <button type="button" disabled={signingOut} className="min-h-11 rounded-lg px-3 focus-visible:ring-2" onClick={() => setConfirmation(null)}>Cancel</button>
              </> : <button type="button" disabled={signingOut} className="min-h-11 rounded-lg border px-3 focus-visible:ring-2" onClick={() => setConfirmation({ scope: 'session', sessionId: session.sessionId })}>Sign out</button>}
            </div>
          </li>)}
        </ul>)}
    </section>
    <section aria-label="Anywhere Access devices">
      <h3 className="text-sm font-semibold">Anywhere Access devices</h3>
      <p className="mt-1 text-sm text-neutral-600">Computers enrolled to act for your account.</p>
      {state.status === 'loading' && <p role="status" className="mt-3 text-sm">Loading devices…</p>}
      {state.status === 'error' && <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <p role="alert">Couldn’t load enrolled devices.</p>
        <button type="button" className="min-h-11 rounded-lg border px-3 focus-visible:ring-2" onClick={() => {
          setState({ status: 'loading' });
          setRequestVersion(version => version + 1);
        }}>Retry</button>
      </div>}
      {state.status === 'ready' && (state.devices.length === 0
        ? <p className="mt-3 text-sm">No enrolled devices.</p>
        : <ul className="mt-3 divide-y divide-neutral-200 rounded-xl border border-neutral-200">
          {state.devices.map(device => {
            const lastSeen = device.lastSeen && Number.isFinite(Date.parse(device.lastSeen)) ? device.lastSeen : null;
            return <li key={device.deviceId} className="flex flex-wrap justify-between gap-x-4 gap-y-1 p-3 text-sm">
              <span className="min-w-0 break-words font-medium">
                {device.deviceName}{device.platform ? ` · ${platformNames[device.platform]}` : ''}
              </span>
              <span className="text-neutral-600">Last seen: {lastSeen
                ? <time dateTime={lastSeen}>{new Date(lastSeen).toLocaleString()}</time>
                : 'Unknown'}</span>
            </li>;
          })}
        </ul>)}
    </section>
  </div>;
}
