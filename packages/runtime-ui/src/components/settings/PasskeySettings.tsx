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
  // Same row layout as the other Account rows: title and actions on the first
  // line, the explanation and status at full width below.
  return <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-xl border border-neutral-200 bg-white p-4">
    <div className="row-span-2 flex h-10 w-10 shrink-0 items-center justify-center self-start rounded-xl bg-neutral-100 text-neutral-800"><Lock size={18} aria-hidden="true" /></div>
    <p className="min-w-0 break-words text-sm font-medium leading-5 text-neutral-950">Passkey verification</p>
    <div className="flex shrink-0 items-center gap-2">
      {status?.enabled && <button type="button" disabled={busy} onClick={() => void change(true)}
        className="rounded-lg px-2 py-2 text-sm font-medium text-neutral-600 hover:text-neutral-950 disabled:opacity-50">Turn off</button>}
      <button type="button" disabled={busy || !status || status.count >= 8} onClick={() => void change()}
        className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-950 transition-colors hover:bg-neutral-100 disabled:opacity-50">{busy ? 'Waiting…' : status?.enabled ? 'Add passkey' : 'Enable'}</button>
    </div>
    <div className="col-span-2 col-start-2 text-xs leading-5 text-neutral-600">
      <p>Off by default. Adds a passkey check after signing in with Google, Apple, or company email.</p>
      {status && <p className="mt-1 font-medium text-neutral-800">{status.enabled ? `On · ${status.count} passkey${status.count === 1 ? '' : 's'}` : 'Off'}</p>}
      {status?.enabled && <p className="mt-1">Add a second passkey as a backup before signing out.</p>}
      {error && <p role="alert" className="mt-1 text-neutral-950">{error}</p>}
    </div>
  </div>;
}
