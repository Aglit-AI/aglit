import type { Context } from 'hono';
import { createHash } from 'node:crypto';
import { parseManagedDeviceEnvelope } from '@aglit-ai/crypto/managed-device-request';
import { verifyThirdPartyDeviceRequest } from '../third-party-api/device-signature-auth';
import { enrolledComputerIdentity } from '../computer-identity';
import { accountFolderDeviceIds, accountFolderKey } from '../account-folder-sync-registry';
import { fetchDeviceRequest, permitsPrivateSshTransport } from './private-device-transport';

export async function proxyAccountFolderExchange(c: Context): Promise<Response|null> {
  const path=new URL(c.req.url).pathname;
  const match=/^\/remote-access\/api\/folder-sync\/groups\/([a-f0-9-]{36})\/exchange$/.exec(path);
  if(!match)return null;
  let stage='route';
  const deny=(status=403)=>{console.warn('[folder-sync] gateway admission denied',stage);return c.json({error:'account_folder_device_scope_denied'},status as 403);};
  if(c.req.method!=='POST'||new URL(c.req.url).search)return deny();
  try {
    const reader=c.req.raw.body?.getReader();if(!reader)return deny();
    const chunks:Uint8Array[]=[];let size=0;
    try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.length;
      if(size>4*1024*1024)return deny();chunks.push(next.value);}}
    finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    const raw=new TextDecoder().decode(bytes);
    stage='envelope';
    const envelope=parseManagedDeviceEnvelope(JSON.parse(raw));
    if(envelope.path!==path||envelope.method!=='POST'||envelope.employeeId!=='folder-sync:'+match[1])return deny();
    stage='signature';
    const proof=await verifyThirdPartyDeviceRequest({request:c.req.raw,expectedPath:path,
      bodySha256:createHash('sha256').update(raw).digest('hex'),env:c.env});
    if(!proof.ok||proof.deviceId!==envelope.sourceDeviceId)return deny();
    stage='identity';
    const [source,target]=await Promise.all([enrolledComputerIdentity(c.env,envelope.sourceDeviceId,{requireEnabled:true}),
      enrolledComputerIdentity(c.env,envelope.targetDeviceId,{requireEnabled:true})]);
    if(!source||!target||source.ownerUserId!==target.ownerUserId||!permitsPrivateSshTransport(c.env,envelope.targetDeviceId))return deny();
    stage='group';
    const group=await c.env.USER_TUNNELS.get(accountFolderKey(source.ownerUserId,match[1]),'json');
    if(!group||group.id!==match[1]||!group.enabled||group.deleted)return deny();
    // Recheck this owner's personal and owned-team enrollment, never generic viewer access.
    stage='membership';
    const registration=await c.env.USER_TUNNELS.get(source.ownerUserId,'json');
    const devices=Array.isArray(registration?.devices)?registration.devices:[];
    const ids=await accountFolderDeviceIds(c.env,source.ownerUserId,source.ownerEmail,devices.filter((d:{enabled?:boolean})=>d.enabled!==false).map((d:{deviceId:string})=>d.deviceId));
    if(![source.deviceId,target.deviceId].every(id=>ids.includes(id)))return deny();
    stage='private-transport';
    const request=new Request('https://private-device.invalid'+path,{method:'POST',headers:c.req.raw.headers,body:raw,redirect:'manual'});
    return await fetchDeviceRequest(c.env,envelope.targetDeviceId,request);
  }catch{
    // Admission has already verified both enrolled identities and group membership.
    // A failed private connection must remain retryable, not masquerade as a
    // revoked device grant. Do not disclose transport errors or envelope data.
    if(stage==='private-transport'){
      console.warn('[folder-sync] private device transport unavailable');
      return c.json({error:'account_folder_device_transport_unavailable'},502);
    }
    return deny();
  }
}
