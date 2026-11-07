import { Lock } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';

export function PasskeySettings({ openExternal }: { openExternal?: (url: string) => Promise<void> }) {
  const client = useMemo(() => createDesktopPublicApiClient(openExternal), [openExternal]);
  const [status, setStatus] = useState<{ enabled: boolean; count: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const read = async () => {
    const result = await client.invoke('/users/me/passkeys', {});
    setStatus({ enabled: result.enabled === true, count: Number(result.count) || 0 });
  };
  useEffect(() => { let active = true; client.invoke('/users/me/passkeys', {}).then(result => {
    if (active) setStatus({ enabled: result.enabled === true, count: Number(result.count) || 0 });
  }).catch(error => { if (active) setError(error.message); }); return () => { active = false; }; }, [client]);
  const change = async (disable = false) => {
    setBusy(true); setError('');
    try {
      await client.invoke(disable ? '/users/me/passkeys/disable' : '/users/me/passkeys/enroll', {});
      await read();
    } catch (error) { setError(error instanceof Error ? error.message : 'Unable to update passkeys.'); }
    finally { setBusy(false); }
  };
  return <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-neutral-200 bg-white p-4">
    <div className="min-w-0 flex-1"><p className="flex items-center gap-2 text-sm font-medium text-neutral-950"><Lock size={16} aria-hidden="true" />Passkey verification</p>
    <p className="mt-1 text-xs leading-5 text-neutral-600">Off by default. Enable an extra passkey check after signing in with Google, Apple, or company email.</p>
    {status && <p className="mt-2 text-xs text-neutral-600">{status.enabled ? `Enabled · ${status.count} passkey${status.count === 1 ? '' : 's'}` : 'Off'}</p>}
    {status?.enabled && <p className="mt-1 text-xs text-neutral-600">Add a second passkey as a backup before signing out.</p>}
    {error && <p role="alert" className="mt-2 text-xs text-neutral-950">{error}</p>}
    </div><div className="flex shrink-0 flex-wrap gap-3">
      <button type="button" disabled={busy || !status || status.count >= 8} onClick={() => void change()}
        className="rounded-lg border border-neutral-300 px-3 py-2 text-xs disabled:opacity-50">{busy ? 'Waiting for verification…' : status?.enabled ? 'Add passkey' : 'Enable passkey verification'}</button>
      {status?.enabled && <button type="button" disabled={busy} onClick={() => void change(true)} className="text-xs text-neutral-600 disabled:opacity-50">Turn off</button>}
    </div>
  </div>;
}
