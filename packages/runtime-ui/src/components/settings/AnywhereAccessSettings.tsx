import { useEffect, useId, useState } from 'react';
import { getRuntimeAPI } from '../../api/runtime-api';
import { useRemoteRouteStore } from '../../stores/remoteRouteStore';
import { usePageStore } from '../../stores/pageStore';
import { typedApi } from '../../api/desktop-api';
import { useAuth } from '../../hooks/useAuth';
import { executeTool } from '../../hooks/useToolsAPI';
import { getRemoteRuntime } from '../../config/remote-runtime';

/** Uses the existing device setting and OAuth boundary; agent IDs grant no access. */
export function AnywhereAccessSettings({ onChange, onSignInRequired, onOpenReview, securityOnly = false }: {
  onChange?: (enabled: boolean) => void;
  onSignInRequired?: () => Promise<void>;
  onOpenReview: () => void;
  securityOnly?: boolean;
}) {
  const { user, signIn, isSigningIn } = useAuth();
  const titleId = useId();
  const descriptionId = useId();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [fingerprint, setFingerprint] = useState('');
  const [fingerprintError, setFingerprintError] = useState(false);
  const canShowFingerprint = !securityOnly && !getRemoteRuntime().enabled && !!user && enabled === true;
  useEffect(() => {
    let current = true;
    setEnabled(null);
    setError(null);
    void typedApi.get('/system/settings').then(result => {
      if (!result.success) throw new Error('Unable to load Anywhere Access.');
      if (current) {
        setEnabled(result.settings?.enableAnywhereAccess === true);
        onChange?.(result.settings?.enableAnywhereAccess === true);
      }
    }).catch(() => { if (current) setError('Unable to load Anywhere Access.'); });
    return () => { current = false; };
  }, [user?.id, reload, onChange]);
  async function toggle() {
    if (busy || isSigningIn) return;
    setBusy(true);
    setError(null);
    try {
      if (!user) { await (onSignInRequired ?? signIn)(); return; }
      if (enabled === null) { setReload(value => value + 1); return; }
      let review: { employeeId: string; sessionId: string } | undefined;
      if (window.electronAPI?.invoke && !getRemoteRuntime().enabled) {
        const api = getRuntimeAPI();
        const metadata = await api.listAgents();
        const employeeId = metadata.installedEmployeeId?.trim();
        if (!metadata.success || !employeeId || !metadata.agents?.some(agent => agent.id === employeeId))
          throw new Error('Installed employee unavailable');
        const session = await api.initSession({ employeeId, userInitiated: true, autoApproveTools: false, focus: false });
        if (!session.success || !session.sessionId) throw new Error('Unable to open approval chat');
        review = { employeeId, sessionId: session.sessionId };
        useRemoteRouteStore.getState().pushRoute({
          ...review, deviceId: null, view: 'chat', sessionInitEmployeeId: employeeId, mode: 'text',
        });
        usePageStore.getState().setCurrentView('new-chat');
        onOpenReview();
      }
      const execution = await executeTool({
        ...(review && { ...review, userHidden: false }),
        toolName: 'p1_system',
        args: { action: enabled ? 'disable_anywhere_access' : 'enable_anywhere_access' },
        x_aglit_ai_tool_reason: 'Change Anywhere Access',
        x_aglit_ai_risk_score: 85,
        x_aglit_ai_approval_request: enabled
          ? 'Disable Anywhere Access on this computer?'
          : 'Enable Anywhere Access on this computer?',
      });
      const result = execution.data as { success?: boolean; enabled?: boolean; requireTwoFactor?: boolean } | undefined;
      if (!execution.success || !result?.success || typeof result.enabled !== 'boolean')
        throw new Error(execution.error || 'Unable to update Anywhere Access.');
      const readback = await typedApi.call<{ success: boolean; settings?: {
        enableAnywhereAccess?: boolean; requireTwoFactor?: boolean;
      } }>({ method: 'GET', path: '/system/settings', skipCache: true });
      if (!readback.success || readback.settings?.enableAnywhereAccess !== result.enabled ||
        readback.settings?.requireTwoFactor !== result.requireTwoFactor)
        throw new Error('Unable to confirm the saved Anywhere Access setting.');
      setEnabled(readback.settings.enableAnywhereAccess);
      onChange?.(readback.settings.enableAnywhereAccess);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '';
      if (/Aglit account session (?:expired|changed)|Not authenticated/i.test(message)) {
        setError('Sign in to Aglit again, then retry Anywhere Access.');
        if (onSignInRequired) await onSignInRequired();
        return;
      }
      setError('Unable to update Anywhere Access. Please try again.');
    }
    finally { setBusy(false); }
  }
  async function showFingerprint() {
    setFingerprintError(false);
    try {
      const result = await typedApi.call<{ success?: boolean; status?: { deviceIdentityFingerprint?: string } }>({
        method: 'GET', path: '/system/remote-user-access', skipCache: true,
      });
      const value = result?.status?.deviceIdentityFingerprint;
      if (!result?.success || !value || !/^[a-f0-9]{64}$/.test(value)) throw new Error('Computer fingerprint unavailable');
      setFingerprint(value);
    } catch { setFingerprintError(true); }
  }
  const pending = busy || isSigningIn;
  return <section aria-labelledby={titleId} className="rounded-xl border border-neutral-200 bg-white p-5 text-sm text-neutral-950">
    <div className="flex items-center justify-between gap-5">
      <div className="min-w-0">
        <h2 id={titleId} className="font-semibold">{securityOnly ? 'Team enrollment security' : 'Anywhere Access'}</h2>
        <p id={descriptionId} className="mt-1 text-xs leading-5 text-neutral-500">
          {securityOnly ? 'New members verify access with a code from a team device.' : 'Connect to this computer from your other devices.'}
        </p>
      </div>
      {!securityOnly && (user && enabled !== null ? (
        <div className="flex shrink-0 items-center gap-3">
          <span role="status" className="text-xs text-neutral-500">{pending ? 'Saving…' : enabled ? 'On' : 'Off'}</span>
          <button type="button" role="switch" aria-checked={enabled} aria-labelledby={titleId} aria-describedby={descriptionId}
            disabled={pending} onClick={() => void toggle()}
            className={`inline-flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 focus-visible:ring-offset-2 disabled:cursor-wait disabled:opacity-50 ${enabled ? 'bg-neutral-950' : 'bg-neutral-200'}`}>
            <span aria-hidden="true" className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform motion-reduce:transition-none ${enabled ? 'translate-x-5' : 'translate-x-0'}`} />
          </button>
        </div>
      ) : (
        <button type="button" disabled={pending || (!!user && !error)} onClick={() => void toggle()}
          className="shrink-0 rounded-lg border border-neutral-200 px-3 py-2 text-xs font-medium hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 disabled:opacity-50">
          {pending ? 'Connecting…' : !user ? 'Sign in' : error ? 'Retry' : 'Loading…'}
        </button>
      ))}
    </div>
    {!securityOnly && <p className="mt-4 border-t border-neutral-100 pt-3 text-xs leading-5 text-neutral-500">New devices need a one-time code from this computer.</p>}
    {canShowFingerprint && <div className="mt-3 text-xs">
      {fingerprint ? <>
        <span className="font-medium">Computer fingerprint</span>
        <code className="mt-1 block select-all break-all text-neutral-600">{fingerprint}</code>
      </> : <button type="button" className="underline" onClick={() => void showFingerprint()}>Show computer fingerprint</button>}
      {fingerprintError && <p role="alert" className="mt-1 text-red-600">Unable to load the computer fingerprint.</p>}
    </div>}
    {error && <p role="alert" className="mt-3 text-xs leading-5 text-red-600">{error}</p>}
  </section>;
}
