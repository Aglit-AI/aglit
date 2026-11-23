import { useEffect, useId, useState } from 'react';
import type { TeamEnrollmentProposal } from '@aglit-ai/crypto/remote-client-enrollment';
import type { TeamEnrollmentProgress } from '@aglit-ai/runtime-api/provider/teams';
import { getRemotePublicApiAuthHeaders } from '../../config/api';
import { enrollTeamComputers } from '../../utils/teamEnrollment';
import { OneTimeCodeField } from '../shared/OneTimeCodeField';
import { RemoteSecurityCodeDialog } from './RemoteSecurityCodeDialog';

export function TeamDeviceEnrollment({ teamId, teamLabel, onClose }: { teamId: string; teamLabel: string; onClose(): void }) {
  const inputId = useId();
  const [proposal, setProposal] = useState<TeamEnrollmentProposal | null>(null);
  const [progress, setProgress] = useState<TeamEnrollmentProgress>({ approvals: [], activated: [] });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(true);
  const [requesting, setRequesting] = useState(true);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController(); let active = true;
    void (async () => {
      const csrf = document.cookie.split(';').map(value => value.trim()).find(value => value.startsWith('aglit_csrf_token='));
      const response = await fetch('/api/team/enrollment', { method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { ...getRemotePublicApiAuthHeaders(), 'Content-Type': 'application/json',
          ...(csrf ? { 'X-AGLIT-CSRF': decodeURIComponent(csrf.slice(csrf.indexOf('=') + 1)) } : {}) }, body: JSON.stringify({ teamId }) });
      const candidate = await response.json();
      if (!response.ok) throw Error(candidate.error || 'Unable to reach trusted devices.');
      if (!active) return;
      setProposal(candidate.proposal);
      const result = await enrollTeamComputers(candidate.proposal, '');
      if (active) {
        setProgress(result);
        if (result.complete) {
          setComplete(true);
          window.dispatchEvent(new Event('aglit:team-device-verified'));
        }
      }
    })().catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to reach trusted devices.'); })
      .finally(() => { if (active) { setBusy(false); setRequesting(false); } });
    return () => { active = false; controller.abort(); };
  }, [teamId]);
  const submit = async (requestCode = false) => {
    if (!proposal || busy) return;
    setBusy(true); setRequesting(requestCode); setError('');
    if (requestCode) setCode('');
    try {
      const result = await enrollTeamComputers(proposal, requestCode ? '' : code, progress);
      setProgress(result);
      if (result.complete) {
        setCode('');
        setComplete(true);
        window.dispatchEvent(new Event('aglit:team-device-verified'));
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Unable to verify the code.'); }
    finally { setBusy(false); setRequesting(false); }
  };
  return <RemoteSecurityCodeDialog isOpen entry description={`Team: ${teamLabel}`} onClose={onClose} zIndex={100040}>
    <form data-aglit-auth-challenge="true" className="space-y-6" onSubmit={event => { event.preventDefault(); if (complete) onClose(); else if (code.length === 6) void submit(); }}>
      <p className="text-sm leading-relaxed text-[var(--aglit-color-secondary)]">
        {complete ? 'Approved. Your trusted devices will connect securely, including when they return online.'
          : 'Approve sign-in on any trusted device, then enter its security code.'}
      </p>
      {!complete && <OneTimeCodeField inputId={inputId} label="Security code" value={code}
        onChange={value => { setCode(value.replace(/\D/g, '').slice(0, 6)); setError(''); }}
        onResend={() => void submit(true)} resendLabel="Send new code" resendPendingLabel="Sending…"
        disabled={busy} resendDisabled={busy || !proposal} resending={requesting}
        labelClassName="text-[var(--aglit-color-secondary)]" resendClassName="text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-text)]"
        inputClassName="border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] text-[var(--aglit-color-text)] focus:border-[var(--aglit-color-focus)] focus:ring-[var(--aglit-color-border)]" />}
      {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
      <div className="flex justify-end gap-3 border-t border-[var(--aglit-color-border)] pt-4">
        {!complete && <button type="button" onClick={onClose} className="rounded-full border border-[var(--aglit-color-border)] px-4 py-2 text-xs font-medium text-[var(--aglit-color-text)]">Cancel</button>}
        <button type="button" onClick={() => complete ? onClose() : void submit()} disabled={!complete && (busy || code.length !== 6 || !proposal)}
          className="rounded-full bg-[var(--aglit-color-primary)] px-4 py-2 text-xs font-medium text-[var(--aglit-color-on-primary)] disabled:opacity-50">
          {complete ? 'Done' : busy && !requesting ? 'Verifying…' : 'Verify and connect'}
        </button>
      </div>
    </form>
  </RemoteSecurityCodeDialog>;
}
