import { useState } from 'react';
import { Copy } from 'lucide-react';
import type { RemoteTwoFactorChallenge } from '@aglit-ai/types';
import { useTypedTranslation } from '../../i18n';

export function RemoteSecurityCodeContent({challenge,onApprove,onCopy,onCancel,standalone=false}:{challenge:RemoteTwoFactorChallenge;onApprove?:()=>Promise<void>;onCopy:()=>void;onCancel:()=>void;standalone?:boolean}) {
 const {t}=useTypedTranslation();
 const [approvedId,setApprovedId]=useState<string|null>(null);
 const [approving,setApproving]=useState(false);
 const [error,setError]=useState('');
 const approved=approvedId===challenge.challengeId;
 const approve=async()=>{if(approving)return;setApproving(true);setError('');try{await onApprove?.();setApprovedId(challenge.challengeId);}catch{setError('This sign-in request expired. Request a new code.');}finally{setApproving(false);}};
 const deviceLabel=challenge.deviceLabel?.trim();
 const clientLabel=challenge.userAgentSummary?.trim();
 const device=deviceLabel && deviceLabel.toLowerCase()!=='unknown device' ? deviceLabel : clientLabel || t('dialogs.remoteDevice.unnamedDevice');
 const normalize=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
 const clientParts=clientLabel?.split('·').map(part=>part.trim());
 const client=clientLabel && normalize(clientLabel)!==normalize(device)
   ? (clientParts && normalize(clientParts[0])===normalize(device) ? clientParts.slice(1).join(' · ') : clientLabel)
   : null;
 const requestedAt=new Date(challenge.createdAt);
 return (
          <div className={standalone ? "flex min-h-0 flex-1 flex-col gap-6" : "space-y-6"}>
            <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-4">
              <p className="break-words text-base font-semibold text-neutral-950">{device}</p>
              <p className="mt-1 break-all text-sm text-neutral-700">{challenge.userEmail}</p>
            </div>
            <p className="text-sm text-neutral-600 leading-relaxed">
              {approved ? t('dialogs.remoteDevice.enterCode', { device }) : `Allow ${device} to sign in? Approve to reveal its security code.`}
            </p>
            {approved && <div className="flex items-center gap-3">
              <div className="flex-1 rounded-2xl border border-neutral-200 bg-neutral-50 px-4 py-4 text-center text-4xl font-semibold tracking-[0.45em] text-neutral-950">
                {challenge.code ?? '------'}
              </div>
              <button
                type="button"
                onClick={onCopy}
                className="inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-neutral-200 bg-white text-neutral-700 transition hover:border-neutral-300 hover:text-neutral-950"
                title={t('common.action.copy')}
              >
                <Copy className="h-4 w-4" />
              </button>
            </div>}
            <div className="space-y-1 text-xs text-neutral-500">
              <p>
                {t('dialogs.remoteDevice.userEmail')}:{' '}
                <span className="font-medium text-neutral-900">{challenge.userEmail}</span>
              </p>
              <p>
                {t('dialogs.remoteDevice.device')}:{' '}
                <span className="font-medium text-neutral-900">
                  {device}
                </span>
              </p>
              {client ? (
                <p>
                  {t('dialogs.remoteDevice.client')}:{' '}
                  <span className="font-medium text-neutral-900">
                    {client}
                  </span>
                </p>
              ) : null}
              {Number.isFinite(requestedAt.getTime()) && (
                <p>
                  Requested at{' '}
                  <time dateTime={challenge.createdAt} className="font-medium text-neutral-900">
                    {requestedAt.toLocaleTimeString([], {hour:'numeric', minute:'2-digit', second:'2-digit'})}
                  </time>
                </p>
              )}
            </div>
            {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
            {!approved && <div className={`flex ${standalone ? 'mt-auto shrink-0 justify-end' : 'justify-end'} gap-3 pt-4 border-t border-neutral-200`}>
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center justify-center rounded-full border border-neutral-200 bg-white px-4 py-2 text-xs font-medium text-neutral-700 transition hover:bg-neutral-50"
              >
                Reject
              </button>
              <button type="button" disabled={approving} onClick={() => void approve()}
                className="rounded-full bg-neutral-950 px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
                Approve
              </button>
            </div>}
          </div>
 );
}
