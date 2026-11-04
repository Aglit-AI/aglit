import { useEffect, useState } from 'react';
import type { RemoteTwoFactorChallenge } from '@aglit-ai/types';
import { useTypedTranslation } from '../../i18n';
import { RemoteSecurityCodeDialog } from './RemoteSecurityCodeDialog';
import { RemoteSecurityCodeContent } from './RemoteSecurityCodeContent';

type SecurityBridge = { request(action:'get'|'approve'|'copy'|'hide'|'cancel'):Promise<RemoteTwoFactorChallenge|null|void> };
export default function RemoteSecurityWindow() {
  const {t}=useTypedTranslation();
  const bridge=(window as unknown as {electronAPI?:{remoteSecurity?:SecurityBridge}}).electronAPI?.remoteSecurity;
  const [challenge,setChallenge]=useState<RemoteTwoFactorChallenge|null>(null);
  useEffect(()=>{document.title=t('dialogs.remoteDevice.title');},[t]);
  useEffect(()=>{let active=true;const refresh=()=>void bridge?.request('get').then(value=>{if(active)setChallenge(value as RemoteTwoFactorChallenge|null);}).catch(()=>{if(active)setChallenge(null);});refresh();const timer=setInterval(refresh,500);return()=>{active=false;clearInterval(timer);};},[bridge]);
  const action=(value:'copy'|'hide'|'cancel')=>()=>{void bridge?.request(value);};
  return <RemoteSecurityCodeDialog isOpen={Boolean(challenge)} onClose={action('cancel')} standalone>
    {challenge&&<RemoteSecurityCodeContent key={challenge.challengeId} standalone challenge={challenge} onApprove={async () => { const value = await bridge?.request('approve'); if (!value) throw Error('Sign-in request expired'); setChallenge(value as RemoteTwoFactorChallenge); }} onCopy={action('copy')} onHide={action('hide')} onCancel={action('cancel')}/>}
  </RemoteSecurityCodeDialog>;
}
