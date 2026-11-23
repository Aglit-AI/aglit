import { useEffect, useId, useRef, useState } from 'react';
import { enrollTeamComputers } from '../../utils/teamEnrollment';
import { applyTeamSecurityCertificate, readTeamSecurity, type TeamSecuritySnapshot } from '../../utils/teamSecurity';
import type { TeamEnrollmentProgress } from '@aglit-ai/runtime-api/provider/teams';
import { OneTimeCodeField } from '../shared/OneTimeCodeField';
import { RemoteSecurityCodeDialog } from './RemoteSecurityCodeDialog';
import { useDeviceChanges } from '../../hooks/useDeviceChanges';

/** Same any-device PAKE as enrollment. The code never enters a tool or relay payload. */
export function TeamSecurityChange({ snapshot, required, teamLabel, onClose, onComplete }: {
  snapshot:TeamSecuritySnapshot;required:boolean;teamLabel:string;onClose():void;onComplete(value:TeamSecuritySnapshot):void;
}) {
  const active=useRef(true);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const inputId=useId();
  const [proposal]=useState(()=>({...snapshot.proposal,security:{requireTwoFactor:required,revision:snapshot.revision+1}}));
  const [progress,setProgress]=useState<TeamEnrollmentProgress>({approvals:[],activated:[]});
  const [code,setCode]=useState(''),[busy,setBusy]=useState(true),[error,setError]=useState('');
  const [issuer,setIssuer]=useState<string|null>(null),[status,setStatus]=useState<TeamSecuritySnapshot>(snapshot);
  const [submitted,setSubmitted]=useState(false);
  useEffect(()=>{let active=true;void enrollTeamComputers(proposal,'').then(value=>{if(active)setProgress(value);})
    .catch(reason=>{if(active)setError(reason instanceof Error?reason.message:'Unable to request a code.');}).finally(()=>{if(active)setBusy(false);});return()=>{active=false;};},[proposal]);
  const check=async()=>{
    if(!issuer)return;
    const next=await readTeamSecurity(snapshot.teamId,[issuer]);if(!active.current)return;setStatus(next);
    if(next.requireTwoFactor===required&&next.revision>=proposal.security.revision)onComplete(next);
  };
  // The issuer announces each saved phase; re-read then instead of every 5 seconds.
  const checkRef=useRef(check);checkRef.current=check;
  useDeviceChanges('team-security',()=>{void checkRef.current().catch(()=>{});},{enabled:submitted&&Boolean(issuer),deviceId:issuer});
  const submit=async()=>{
    if(busy||submitted||code.length!==6)return;setBusy(true);setError('');
    try{
      const result=await enrollTeamComputers(proposal,code,progress);setProgress(result);setCode('');
      const certificate=result.approvals[0];if(!result.complete||!certificate)throw Error('Device code verification did not finish.');
      setIssuer(certificate.issuerDeviceId);setSubmitted(true);
      const next=await applyTeamSecurityCertificate(certificate);if(!active.current)return;setStatus(next);
      if(next.requireTwoFactor===required&&next.revision>=proposal.security.revision)onComplete(next);
    }catch(reason){setError(reason instanceof Error?reason.message:'Unable to confirm the security request. Check its original action before retrying.');}
    finally{setBusy(false);}
  };
  return <RemoteSecurityCodeDialog isOpen entry description={`Team: ${teamLabel}`} onClose={onClose} zIndex={100040}>
    <form data-aglit-auth-challenge="true" className="space-y-6" onSubmit={event=>{event.preventDefault();void submit();}}>
      <p className="text-sm leading-relaxed text-[var(--aglit-color-secondary)]">{submitted
        ? 'The verified device broadcasts this request. Every team device must acknowledge it before the change applies. Offline devices keep it pending.'
        : `Enter one code from any team device to ${required?'enable':'turn off'} device 2FA. That device broadcasts the request to the rest of the team.`}</p>
      {!submitted&&<OneTimeCodeField inputId={inputId} label="Security code" value={code} onChange={value=>setCode(value.replace(/\D/g,'').slice(0,6))}
        onResend={()=>{setBusy(true);setError('');void enrollTeamComputers(proposal,'',progress).then(setProgress).catch(reason=>setError(reason.message)).finally(()=>setBusy(false));}}
        resendLabel="Send new code" resendPendingLabel="Sending…" disabled={busy} resendDisabled={busy} resending={busy}
        labelClassName="text-[var(--aglit-color-secondary)]" resendClassName="text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-text)]" inputClassName="border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] text-[var(--aglit-color-text)]"/>}
      {submitted&&<p role="status" className="text-xs text-[var(--aglit-color-secondary)]">{status.pending?`${status.pending.acknowledged} of ${status.pending.total} devices acknowledged. `:''}{status.requireTwoFactor?'Device 2FA is still on.':'Device 2FA is off.'}</p>}
      {error&&<p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
      <div className="flex justify-end gap-3 border-t border-[var(--aglit-color-border)] pt-4">
        <button type="button" onClick={onClose} className="rounded-full border border-[var(--aglit-color-border)] px-4 py-2 text-xs font-medium text-[var(--aglit-color-text)]">{submitted?'Close':'Cancel'}</button>
        <button type="button" disabled={busy||(!submitted&&code.length!==6)} onClick={()=>submitted?void check().catch(reason=>setError(reason.message)):void submit()}
          className="rounded-full bg-[var(--aglit-color-primary)] px-4 py-2 text-xs font-medium text-[var(--aglit-color-on-primary)] disabled:opacity-50">{busy?'Verifying…':submitted?'Check status':'Verify and apply'}</button>
      </div>
    </form>
  </RemoteSecurityCodeDialog>;
}
