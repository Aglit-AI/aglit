import { getMobileComputersBridge } from '../../../../host-setup-shared/src/contracts/mobile-computers';
import { useState } from 'react';
import { UserPlus } from 'lucide-react';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import { requestCustomerNewHire } from '../../../../host-setup-shared/src/contracts/customer-new-hire';
import type { CustomerHostComputersBridge } from '../../../../host-setup-shared/src/contracts/customer-host-computers';

export function NewHireAction({ onClose }: { onClose(): void }) {
  const native = (window as unknown as { electronAPI?: { platform?: string; hostComputers?: CustomerHostComputersBridge } }).electronAPI;
  const desktop = Boolean(native?.platform);
  const mobile = getMobileComputersBridge();
  const [open, setOpen] = useState(false), [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false), [sent, setSent] = useState(false), [error, setError] = useState<string | null>(null);
  async function submit() {
    if (busy) return; setBusy(true); setError(null);
    try {
      await requestCustomerNewHire({ desktop, host: native?.hostComputers, email,
        requestCloud: async email => { await createDesktopPublicApiClient().invoke('/demo-requests', {
          email, requestType: 'hire_employee', computerCount: 1,
          workflowDescription: 'Provision a new cloud device for a new employee requested from the Aglit web employee selector.',
        }); },
      });
      if (desktop) onClose(); else setSent(true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'New hire setup could not start. Try again.'); }
    finally { setBusy(false); }
  }
  async function createMobile() {
    if (!mobile || busy) return;
    setBusy(true); setError(null);
    try { await mobile.create(); onClose(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Mobile employee setup could not start'); }
    finally { setBusy(false); }
  }
  return <>
    <button type="button" disabled={busy} onClick={() => { if (mobile) void createMobile(); else if (desktop) void submit(); else setOpen(true); }}
      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-[12px] bg-neutral-950 px-3 text-[12px] font-semibold text-white transition hover:bg-neutral-800 disabled:opacity-50">
      <UserPlus size={15} aria-hidden="true" />{busy ? 'Starting setup…' : mobile ? 'New employee' : 'New Hire'}
    </button>
    {!desktop && <p className="mt-2 px-1 text-left text-xs leading-5 text-neutral-500">
      For a desktop employee, <a href="https://aglit.ai/download" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">install the desktop app</a>.
      {' '}For a persistent cloud employee, <button type="button" className="underline underline-offset-2" onClick={() => setOpen(true)}>send an inquiry</button>.
    </p>}
    {!open && error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
    {open && <div className="fixed inset-0 z-[1200] flex items-center justify-center bg-neutral-950/35 px-4">
      <form onSubmit={event => { event.preventDefault(); void submit(); }} className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-5 text-sm text-neutral-950 shadow-xl">
        <h2 className="text-base font-semibold">{sent ? 'Request sent' : 'New cloud employee'}</h2>
        <p className="text-neutral-600">{sent ? 'We’ve emailed your request for a new cloud device.' : 'We’ll email a request to set up a new cloud device for you.'}</p>
        {!sent && <label className="block">Your email<input type="email" required autoComplete="email" value={email}
          onChange={event => setEmail(event.target.value)} className="mt-1 block w-full rounded-lg border border-neutral-200 px-3 py-2" /></label>}
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={() => { setOpen(false); if (sent) onClose(); }} className="rounded-lg border border-neutral-200 px-3 py-2">{sent ? 'Close' : 'Cancel'}</button>
          {!sent && <button type="submit" disabled={busy} className="rounded-lg bg-neutral-950 px-3 py-2 text-white disabled:opacity-50">{busy ? 'Sending…' : 'Request employee'}</button>}
        </div>
      </form>
    </div>}
  </>;
}
