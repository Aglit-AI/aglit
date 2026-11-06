import { useEffect, useState } from 'react';
import type { RemoteTwoFactorChallenge } from '@aglit-ai/types';
import { useTypedTranslation } from '../../i18n';
import { RemoteSecurityCodeDialog } from './RemoteSecurityCodeDialog';
import { RemoteSecurityCodeContent } from './RemoteSecurityCodeContent';

type PendingRequest = Pick<RemoteTwoFactorChallenge, 'challengeId'|'deviceLabel'|'createdAt'>;
type SecurityBridge = { request(action:'get'|'approve'|'copy'|'hide'|'cancel'|'requests'|'select', challengeId?:string):Promise<RemoteTwoFactorChallenge|PendingRequest[]|null|void> };
export default function RemoteSecurityWindow() {
  const {t}=useTypedTranslation();
  const runtimeName = new URLSearchParams(window.location.search).get('runtimeName') || undefined;
  const bridge=(window as unknown as {electronAPI?:{remoteSecurity?:SecurityBridge}}).electronAPI?.remoteSecurity;
  const [challenge,setChallenge]=useState<RemoteTwoFactorChallenge|null>(null);
  const [requests,setRequests]=useState<PendingRequest[]>([]);
  useEffect(()=>{document.title=t('dialogs.remoteDevice.title');},[t]);
  useEffect(()=>{let active=true;const refresh=()=>void bridge?.request('get').then(value=>{if(active)setChallenge(value as RemoteTwoFactorChallenge|null);}).catch(()=>{if(active)setChallenge(null);});refresh();const timer=setInterval(refresh,500);return()=>{active=false;clearInterval(timer);};},[bridge]);
  useEffect(()=>{let active=true;const refresh=()=>void bridge?.request('requests').then(value=>{if(active&&Array.isArray(value))setRequests(value);}).catch(()=>{});refresh();const timer=setInterval(refresh,1000);return()=>{active=false;clearInterval(timer);};},[bridge]);
  const action=(value:'copy'|'cancel')=>()=>{void bridge?.request(value, challenge?.challengeId);};
  return <RemoteSecurityCodeDialog isOpen={Boolean(challenge)} onClose={action('cancel')} standalone description={runtimeName}>
    {challenge&&requests.length>1&&<select aria-label="Pending sign-in request" value={challenge.challengeId}
      className="w-full rounded-lg border border-neutral-200 bg-white p-2 text-xs"
      onChange={event=>{void bridge?.request('select',event.target.value).then(value=>setChallenge(value as RemoteTwoFactorChallenge)).catch(()=>{});}}>
      {requests.map(value=><option key={value.challengeId} value={value.challengeId}>{value.deviceLabel} · {new Date(value.createdAt).toLocaleTimeString()} · {value.challengeId.slice(0,8)}</option>)}
    </select>}
    {challenge&&<RemoteSecurityCodeContent key={challenge.challengeId} standalone challenge={challenge} onApprove={async () => { const value = await bridge?.request('approve', challenge.challengeId); if (!value) throw Error('Sign-in request expired'); setChallenge(value as RemoteTwoFactorChallenge); }} onCopy={action('copy')} onCancel={action('cancel')}/>}
  </RemoteSecurityCodeDialog>;
}
