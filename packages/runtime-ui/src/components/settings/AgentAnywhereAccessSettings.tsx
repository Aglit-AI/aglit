import { isCustomerHostGuestView } from '../../api/customer-host-transport';
import { useEffect, useState } from 'react';
import { typedApi } from '../../api/desktop-api';
import { useAuth } from '../../hooks/useAuth';

/** Uses the existing device setting and OAuth boundary; agent IDs grant no access. */
export function AgentAnywhereAccessSettings() {
  const { user, signIn, isSigningIn } = useAuth();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [requireTwoFactor, setRequireTwoFactor] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!isCustomerHostGuestView() && typeof window.electronAPI?.invoke !== 'function') return;
    let current = true;
    setEnabled(null);
    setError(null);
    void typedApi.get('/system/settings').then(result => {
      if (!result.success) throw new Error('Unable to load Anywhere Access.');
      if (current) {
        setEnabled(result.settings?.enableAnywhereAccess === true);
        setRequireTwoFactor(result.settings?.requireTwoFactor === true);
      }
    }).catch(() => { if (current) setError('Unable to load Anywhere Access.'); });
    return () => { current = false; };
  }, [user?.id, reload]);
  async function toggle(twoFactor?: boolean) {
    if (busy || isSigningIn) return;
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
      setEnabled(result.enableAnywhereAccess);
      setRequireTwoFactor(result.requireTwoFactor === true);
    } catch { setError('Unable to update Anywhere Access. Please try again.'); }
    finally { setBusy(false); }
  }
  if (!isCustomerHostGuestView() && typeof window.electronAPI?.invoke !== 'function') return null;
  return <section className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-4 text-xs text-neutral-800">
    <h2 className="text-sm font-semibold text-neutral-950">Anywhere Access</h2>
    <p className="text-neutral-500">Use this AI from your other devices while signed in to your account. This setting applies to its mini computer.</p>
    <label className="flex items-center gap-2">
      <input type="checkbox" checked={requireTwoFactor}
        disabled={busy || isSigningIn || !user || enabled === null}
        onChange={event => void toggle(event.target.checked)} />
      Require a two-factor security code
    </label>
    <p className="text-neutral-500">Off by default. When enabled, new remote sessions require a code from this mini computer. Enabling this signs out existing remote sessions.</p>
    {enabled !== null && <p role="status">{enabled ? 'Enabled' : 'Disabled'}</p>}
    {error && <p role="alert" className="text-red-600">{error}</p>}
    <button type="button" disabled={busy || isSigningIn || (!!user && enabled === null && !error)}
      onClick={() => void toggle()}
      className="rounded-lg border border-neutral-200 px-4 py-2 font-medium disabled:opacity-50">
      {busy || isSigningIn ? 'Connecting…' : !user ? 'Sign in to enable' : enabled === null ? error ? 'Retry' : 'Loading…' : enabled ? 'Disable Anywhere Access' : 'Enable Anywhere Access'}
    </button>
  </section>;
}
