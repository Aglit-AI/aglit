import { requestReference } from '../../utils/remoteSignInDeviceLabel';
import { useState } from 'react';
import { Copy } from 'lucide-react';
import type { RemoteTwoFactorChallenge } from '@aglit-ai/types';
import { useTypedTranslation } from '../../i18n';
import { SignInLocationLine, SignInLocationMap } from './RemoteSignInLocation';

export function getRemoteSecurityDeviceLabel(challenge: RemoteTwoFactorChallenge, fallback: string) {
 const label = challenge.deviceLabel?.trim();
 if (label === 'Console viewer' && challenge.userAgentSummary) {
   return `Console viewer · ${challenge.userAgentSummary}`;
 }
 if (label && !/^unknown device$|^remote-device:|^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(label)) {
   return label;
 }
 return challenge.userAgentSummary?.trim() || fallback;
}

export function RemoteSecurityCodeContent({challenge,onApprove,onCopy,onCancel,onDismiss,standalone=false}:{challenge:RemoteTwoFactorChallenge;onApprove?:()=>Promise<void>;onCopy:()=>void;onCancel:()=>void;onDismiss?:()=>void;standalone?:boolean}) {
 const {t}=useTypedTranslation();
 const [approvedId,setApprovedId]=useState<string|null>(null);
 const [approving,setApproving]=useState(false);
 const [error,setError]=useState('');
 const approved=approvedId===challenge.challengeId;
 const approve=async()=>{if(approving)return;setApproving(true);setError('');try{await onApprove?.();setApprovedId(challenge.challengeId);}catch{setError('This sign-in request expired. Request a new code.');}finally{setApproving(false);}};
 const device=getRemoteSecurityDeviceLabel(challenge, t('dialogs.remoteDevice.unnamedDevice'));
 const requestedAt=new Date(challenge.createdAt);
 const viewer = challenge.deviceLabel === 'Console viewer';
 return (
          <div className={standalone ? "flex min-h-0 flex-1 flex-col gap-6" : "space-y-6"}>
            <div className="shrink-0 overflow-hidden rounded-xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)]">
              <SignInLocationMap location={challenge.location} />
              <div className="p-4">
                <p className="break-words text-base font-semibold text-[var(--aglit-color-text)]">{device}</p>
                <p className="mt-1 break-all text-sm text-[var(--aglit-color-secondary)]">{challenge.userEmail}</p>
                <SignInLocationLine location={challenge.location} />
                {Number.isFinite(requestedAt.getTime()) && (
                  <p className="mt-1 text-xs text-[var(--aglit-color-secondary)]">
                    {viewer ? `Request ${requestReference(challenge.challengeId)} · Opened ` : 'Requested at '}
                    <time dateTime={challenge.createdAt}>
                      {viewer ? requestedAt.toLocaleString([], {month:'short', day:'numeric', hour:'numeric', minute:'2-digit', second:'2-digit', timeZoneName:'short'})
                        : requestedAt.toLocaleTimeString([], {hour:'numeric', minute:'2-digit', second:'2-digit'})}
                    </time>
                  </p>
                )}
              </div>
            </div>
            <p className="text-sm text-[var(--aglit-color-secondary)] leading-relaxed">
              {approved ? t('dialogs.remoteDevice.enterCode', { device }) : viewer
                ? 'Match the request on your Console viewer before approving to reveal the security code.'
                : `Allow ${device} to sign in? Approve to reveal its security code.`}
            </p>
            {approved && <div className="flex items-center gap-3">
              <div className="flex-1 rounded-2xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)] px-4 py-4 text-center text-4xl font-semibold tracking-[0.45em] text-[var(--aglit-color-text)]">
                {challenge.code ?? '------'}
              </div>
              <button
                type="button"
                onClick={onCopy}
                className="inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] text-[var(--aglit-color-text)] transition hover:border-[var(--aglit-color-border)] hover:text-[var(--aglit-color-text)]"
                title={t('common.action.copy')}
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>}
            {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
            {(!approved || onDismiss) && <div className={`flex ${standalone ? 'mt-auto shrink-0 justify-end' : 'justify-end'} gap-3 pt-4 border-t border-[var(--aglit-line-soft)]`}>
              <button
                type="button"
                onClick={approved ? onDismiss : onCancel}
                className="inline-flex items-center justify-center rounded-full border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] px-4 py-2 text-xs font-medium text-[var(--aglit-color-text)] transition hover:bg-[var(--aglit-color-raised)]"
              >
                {approved ? 'Cancel' : 'Reject'}
              </button>
              {!approved &&
              <button type="button" disabled={approving} onClick={() => void approve()}
                className="rounded-full bg-[var(--aglit-color-primary)] px-4 py-2 text-xs font-medium text-[var(--aglit-color-on-primary)] disabled:opacity-50">
                Approve
              </button>}
            </div>}
          </div>
 );
}
