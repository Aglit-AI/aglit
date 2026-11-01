import { useEffect, useState } from 'react';
import type { RemoteTwoFactorChallenge } from '@aglit-ai/types';
import { useTypedTranslation } from '../../i18n';
import { Dialog } from '../Dialog';
import { RemoteSecurityCodeContent } from './RemoteSecurityCodeContent';

type SecurityBridge = { request(action:'get'|'copy'|'hide'|'cancel'):Promise<RemoteTwoFactorChallenge|null|void> };
export default function RemoteSecurityWindow() {
  const {t}=useTypedTranslation();
  const bridge=(window as unknown as {electronAPI?:{remoteSecurity?:SecurityBridge}}).electronAPI?.remoteSecurity;
  const [challenge,setChallenge]=useState<RemoteTwoFactorChallenge|null>(null);
  useEffect(()=>{document.title=t('dialogs.remoteDevice.title');},[t]);
  useEffect(()=>{let active=true;const refresh=()=>void bridge?.request('get').then(value=>{if(active)setChallenge(value as RemoteTwoFactorChallenge|null);}).catch(()=>{if(active)setChallenge(null);});refresh();const timer=setInterval(refresh,500);return()=>{active=false;clearInterval(timer);};},[bridge]);
  const action=(value:'copy'|'hide'|'cancel')=>()=>{void bridge?.request(value);};
  return <Dialog isOpen={Boolean(challenge)} onClose={action('cancel')} title={t('dialogs.remoteDevice.title')} maxWidth="sm" variant="floating-window" overlayPaddingClassName="p-0" compactNavigation={false} fullScreenOnCompact showCloseButton={false}>
    {challenge&&<RemoteSecurityCodeContent standalone challenge={challenge} onCopy={action('copy')} onHide={action('hide')} onCancel={action('cancel')}/>}
  </Dialog>;
}
