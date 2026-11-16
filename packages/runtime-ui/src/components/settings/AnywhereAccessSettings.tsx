import { isCustomerHostGuestView } from '../../api/customer-host-transport';
import { useEffect, useId, useState } from 'react';
import { typedApi } from '../../api/desktop-api';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useAuth } from '../../hooks/useAuth';

/** Uses the existing device setting and OAuth boundary; agent IDs grant no access. */
export function AnywhereAccessSettings({ onChange, onSignInRequired, securityOnly = false }: {
  onChange?: (enabled: boolean) => void;
  onSignInRequired?: () => Promise<void>;
  securityOnly?: boolean;
}) {
  const localDesktop = isCustomerHostGuestView() ||
    (!getRemoteRuntime().enabled && typeof window.electronAPI?.invoke === 'function');
  const { user, signIn, isSigningIn } = useAuth();
  const titleId = useId();
  const descriptionId = useId();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!localDesktop) return;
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
  }, [user?.id, reload, localDesktop, onChange]);
  async function toggle() {
    if (!localDesktop || busy || isSigningIn) return;
    setBusy(true);
    setError(null);
    try {
      if (!user) { await (onSignInRequired ?? signIn)(); return; }
      if (enabled === null) { setReload(value => value + 1); return; }
      const result = await typedApi.put('/system/settings/anywhere-access', {
        enableAnywhereAccess: !enabled,
      });
      if (!result.success || typeof result.enableAnywhereAccess !== 'boolean')
        throw new Error('Unable to update Anywhere Access.');
      const readback = await typedApi.call<{ success: boolean; settings?: {
        enableAnywhereAccess?: boolean; requireTwoFactor?: boolean;
      } }>({ method: 'GET', path: '/system/settings', skipCache: true });
      if (!readback.success || readback.settings?.enableAnywhereAccess !== result.enableAnywhereAccess ||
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
      setError(/cancel/i.test(message) ? 'Authentication was cancelled. Anywhere Access was not changed.' :
        /OS authentication timed out/i.test(message) ? 'System authentication timed out. If you couldn’t see the prompt, retry from the computer’s local desktop.' :
        /OS authentication did not complete/i.test(message) ? 'System authentication did not complete. Please retry from this computer.' :
        /Touch ID|Hello|OS authentication/i.test(message) ? 'System authentication is required to change Anywhere Access. Retry from this computer.' :
        'Unable to update Anywhere Access. Please try again.');
    }
    finally { setBusy(false); }
  }
  if (!localDesktop) return null;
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
          <span role="status" className="text-xs text-neutral-500">{pending ? 'Waiting for system authentication…' : enabled ? 'On' : 'Off'}</span>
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
    {error && <p role="alert" className="mt-3 text-xs leading-5 text-red-600">{error}</p>}
  </section>;
}
