import { Copy } from 'lucide-react';
import type { RemoteTwoFactorChallenge } from '@aglit-ai/types';
import { useTypedTranslation } from '../../i18n';

export function RemoteSecurityCodeContent({challenge,onCopy,onHide,onCancel,standalone=false}:{challenge:RemoteTwoFactorChallenge;onCopy:()=>void;onHide:()=>void;onCancel:()=>void;standalone?:boolean}) {
 const {t}=useTypedTranslation();
 const deviceLabel=challenge.deviceLabel?.trim();
 const clientLabel=challenge.userAgentSummary?.trim();
 const device=deviceLabel && deviceLabel.toLowerCase()!=='unknown device' ? deviceLabel : clientLabel || t('dialogs.remoteDevice.unnamedDevice');
 const normalize=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
 const clientParts=clientLabel?.split('·').map(part=>part.trim());
 const client=clientLabel && normalize(clientLabel)!==normalize(device)
   ? (clientParts && normalize(clientParts[0])===normalize(device) ? clientParts.slice(1).join(' · ') : clientLabel)
   : null;
 return (
          <div className="space-y-6">
            <p className="text-sm text-neutral-600 leading-relaxed">
              {t('dialogs.remoteDevice.enterCode', {
                device,
              })}
            </p>
            <div className="flex items-center gap-3">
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
            </div>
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
            </div>
            <div className={`flex ${standalone ? 'justify-end' : 'justify-between'} gap-3 pt-4 border-t border-neutral-200`}>
              {!standalone && <button
                type="button"
                onClick={onHide}
                className="inline-flex items-center justify-center rounded-full border border-neutral-200 px-4 py-2 text-xs font-medium text-neutral-700 transition hover:bg-neutral-100"
              >
                {t('common.action.hide')}
              </button>}
              <button
                type="button"
                onClick={onCancel}
                className="inline-flex items-center justify-center rounded-full border border-neutral-200 bg-white px-4 py-2 text-xs font-medium text-neutral-700 transition hover:bg-neutral-50"
              >
                {t(standalone ? 'common.action.cancel' : 'dialogs.remoteDevice.cancelCode')}
              </button>
            </div>
          </div>
 );
}
