import { remoteSecurityBridge } from '../../utils/remoteSecurityBridge';
import { useEffect, useState } from 'react';
import type { RemoteTwoFactorChallenge } from '@aglit-ai/types';
import { useTypedTranslation } from '../../i18n';
import { RemoteSecurityCodeDialog } from './RemoteSecurityCodeDialog';
import { getRemoteSecurityDeviceLabel, RemoteSecurityCodeContent } from './RemoteSecurityCodeContent';

type SecurityChallenge = RemoteTwoFactorChallenge & { teamLabel?: string };
type SecurityBridge = { request(action:'get'|'approve'|'copy'|'hide'|'cancel', challengeId?:string):Promise<SecurityChallenge|null|void>; onChanged?(listener:()=>void):()=>void };
export default function RemoteSecurityWindow() {
  const {t}=useTypedTranslation();
  const runtimeName = new URLSearchParams(window.location.search).get('runtimeName') || undefined;
  const computerName = new URLSearchParams(window.location.search).get('computerName');
  const bridge=remoteSecurityBridge() as SecurityBridge | undefined;
  const [challenge,setChallenge]=useState<SecurityChallenge|null>(null);
  const device = challenge && getRemoteSecurityDeviceLabel(challenge, t('dialogs.remoteDevice.unnamedDevice'));
  const createdAt = challenge?.createdAt;
  useEffect(()=>{document.title=device && createdAt ? `${t('dialogs.remoteDevice.title')} — ${device} · ${new Date(createdAt).toLocaleTimeString()}` : t('dialogs.remoteDevice.title');},[t,device,createdAt]);
  useEffect(()=>{let active=true;const refresh=()=>void bridge?.request('get').then(value=>{if(active)setChallenge(value as SecurityChallenge|null);}).catch(()=>{if(active)setChallenge(null);});refresh();const release=bridge?.onChanged?.(refresh);return()=>{active=false;release?.();};},[bridge]);
  const action=(value:'copy'|'cancel'|'hide')=>()=>{void bridge?.request(value, challenge?.challengeId);};
  const context = challenge?.teamLabel ? `Team: ${challenge.teamLabel}` : runtimeName;
  const description = challenge?.deviceLabel === 'Console viewer' && computerName
    ? [context, `Viewing ${computerName}`].filter(Boolean).join(' · ') : context;
  return <RemoteSecurityCodeDialog isOpen={Boolean(challenge)} onClose={action('hide')} standalone description={description}>
    {challenge&&<RemoteSecurityCodeContent key={challenge.challengeId} standalone challenge={challenge} onApprove={async () => { const value = await bridge?.request('approve', challenge.challengeId); if (!value) throw Error('Sign-in request expired'); setChallenge(value); }} onCopy={action('copy')} onCancel={action('cancel')} onDismiss={action('hide')}/>}
  </RemoteSecurityCodeDialog>;
}
