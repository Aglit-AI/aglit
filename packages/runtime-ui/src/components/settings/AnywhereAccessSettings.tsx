import { isCustomerHostGuestView } from '../../api/customer-host-transport';
import { useEffect, useState } from 'react';
import { typedApi } from '../../api/desktop-api';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { useAuth } from '../../hooks/useAuth';

/** Uses the existing device setting and OAuth boundary; agent IDs grant no access. */
export function AnywhereAccessSettings({ onChange, securityOnly = false }: { onChange?: (enabled: boolean) => void; securityOnly?: boolean }) {
  const localDesktop = isCustomerHostGuestView() ||
    (!getRemoteRuntime().enabled && typeof window.electronAPI?.invoke === 'function');
  const { user, signIn, isSigningIn } = useAuth();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [requireTwoFactor, setRequireTwoFactor] = useState(true);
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
        setRequireTwoFactor(result.settings?.requireTwoFactor === true);
      }
    }).catch(() => { if (current) setError('Unable to load Anywhere Access.'); });
    return () => { current = false; };
  }, [user?.id, reload, localDesktop, onChange]);
  async function toggle(twoFactor?: boolean) {
    if (!localDesktop || busy || isSigningIn) return;
    setBusy(true);
    setError(null);
    try {
      if (!user) { await signIn(); return; }
      if (enabled === null) { setReload(value => value + 1); return; }
      const result = await typedApi.put('/system/settings/anywhere-access', {
        enableAnywhereAccess: twoFactor === undefined ? !enabled : enabled,
        ...(twoFactor === undefined ? {} : { requireTwoFactor: twoFactor }),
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
      setRequireTwoFactor(readback.settings.requireTwoFactor === true);
      onChange?.(readback.settings.enableAnywhereAccess);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '';
      setError(/cancel/i.test(message) ? 'Authentication was cancelled. Anywhere Access was not changed.' :
        /Touch ID|Hello|OS authentication/i.test(message) ? 'Confirm with Touch ID or Windows Hello to change Anywhere Access.' :
        'Unable to update Anywhere Access. Please try again.');
    }
    finally { setBusy(false); }
  }
  if (!localDesktop) return null;
  return <section className="space-y-3 rounded-xl border border-slate-700/50 bg-slate-900/70 p-4 text-xs text-slate-200">
    <h2 className="text-sm font-semibold text-slate-100">{securityOnly ? 'Team enrollment security' : 'Anywhere Access'}</h2>
    {!securityOnly && <p className="text-slate-400">Connect to this computer from your other devices, including private SSH on supported personal computers. Enable or disable access here on the original desktop or host.</p>}
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={requireTwoFactor}
        disabled={busy || isSigningIn || !user || enabled === null}
        onChange={event => void toggle(event.target.checked)} />
      Require a security code
    </label>
    <p className="text-slate-400">This security setting is shared by Anywhere Access and Teams. Enroll using the same device security code and trusted session. Enabling this signs out existing remote sessions.</p>
    {!securityOnly && enabled !== null && <p role="status">{enabled ? 'Enabled' : 'Disabled'}</p>}
    {error && <p role="alert" className="text-red-600">{error}</p>}
    {!securityOnly && <button type="button" disabled={busy || isSigningIn || (!!user && enabled === null && !error)}
      onClick={() => void toggle()}
      className="rounded-lg border border-slate-700 px-4 py-2 font-medium disabled:opacity-50">
      {busy || isSigningIn ? 'Connecting…' : !user ? 'Sign in to enable' : enabled === null ? error ? 'Retry' : 'Loading…' : enabled ? 'Disable Anywhere Access' : 'Enable Anywhere Access'}
    </button>}
  </section>;
}
