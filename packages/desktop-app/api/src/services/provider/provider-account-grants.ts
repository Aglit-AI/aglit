import { poolEligibleAccounts } from './team-pool-reserve';
import type { RuntimeApi } from '@aglit-ai/types';
import { createHash, createPublicKey, randomUUID, sign, verify } from 'node:crypto';
import path from 'node:path';
import { unlink } from 'node:fs/promises';
import { sealManagedDeviceEnvelope, openManagedDeviceEnvelope, parseManagedDeviceEnvelope } from '@aglit-ai/crypto/managed-device-request';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { projectCatalog, type ModelConnectionService, type ModelAccessCredential, type LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { RegisteredModelEndpoint } from '@aglit-ai/runtime-api/node/providers/model-connection-store';
import type { FileStorageManager } from '../core/file-storage-manager';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { approvedEnrollmentTeam } from '../remote/team-enrollment-state';
import { readPrivateDriveRecord, writePrivateDriveRecord } from '../devices/aglit-project-drive.cjs';
import { currentModelOwner } from './user-model-connections';
import { createBearerAuthHeaders, createDesktopPublicApiClient } from '../../utils/public-api-client';
import { desktopTeamExtension } from '../../edition';

const route = '/remote-access/api/models/provider-accounts/sync';
const leaseMs = 10 * 60_000;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const denied = () => Error('Provider account grant unavailable');
type Grant = { account: string; identity: string };
type Bundle = { nonce: string; revision: number; expiresAt: number; envelope: ReturnType<typeof parseManagedDeviceEnvelope>; signature: string };
type Receipt = { revision: number; digest: string | null };
type Granted = { id: string; binding: ModelAccessCredential };
type GrantPayload = { owner: string; team?: string; accounts: Granted[]; catalog: RuntimeApi.ModelEndpointCatalog };
type TeamGrant = { teamId: string; readPoolAccounts(): Promise<readonly string[]> };
type LocalProjection = {packet: Bundle; catalog?: RuntimeApi.ModelEndpointCatalog; enrollment?: string | null;
  accounts: {id:string;expiresAt:number;models:string[]}[]};
type Owner = { ownerId: string; sessionId: string };
type ProjectionPolicy = { teamId: string; accounts: { deviceId: string; connectionId: string }[] };
const localDevice = () => getLocalSessionDeviceId();
const projectionTeamKey = (owner: Owner) => JSON.stringify([owner.ownerId, owner.sessionId, localDevice()]);
export const readProviderProjectionPolicy = (storage: FileStorageManager, owner: Owner) =>
  storage.get<ProjectionPolicy | null>('model-account-pool-projection', projectionTeamKey(owner));
export const setProviderProjectionPolicy = (storage: FileStorageManager, owner: Owner, policy: ProjectionPolicy | null) =>
  storage.put('model-account-pool-projection', projectionTeamKey(owner), policy);
const publicFingerprint = (key: string) => createHash('sha256').update(createPublicKey(key).export({type:'spki',format:'der'})).digest('hex');
async function enrolledKey(storage: FileStorageManager, device: string, fingerprint: string, teamId?: string) {
  const team = await currentEnrollmentTeam(storage, localDevice(), 'required');
  if (teamId && team?.teamId !== teamId) throw denied();
  const key = team?.computers.find(peer => peer.deviceId === device)?.publicKey;
  if (device === localDevice() || !key || publicFingerprint(key) !== fingerprint) throw denied();
  return key;
}
const originScope = (owner: Owner, recipient: string, key: string, teamId?: string) =>
  digest(['issued',owner.ownerId,localDevice(),recipient,key,...(teamId ? [teamId] : [])]);
const replicaScope = (owner: Owner, source: string, pin: string, targetPin: string, teamId?: string) =>
  digest(['received',owner.ownerId,owner.sessionId,localDevice(),targetPin,source,pin,...(teamId ? [teamId] : [])]);
const file = (storage: FileStorageManager, scope: string, content: string) =>
  path.join(storage.userDataPath,'provider-accounts','v1','devices',scope,content);
const proof = ({nonce,revision,expiresAt,envelope}: Omit<Bundle,'signature'>) =>
  Buffer.from(JSON.stringify(['provider-accounts/v1',nonce,revision,expiresAt,envelope]));
async function accountAccess(account: LocalModelConnection) {
  if (!account.available || !account.readCredential || !account.models.length) throw denied();
  const binding = await account.readCredential(account.models[0].id);
  const apiKey = account.credentialInfo?.kind === 'api_key';
  if (!binding.apiKey || !apiKey && (!account.account_key || !binding.expiresAt || !Number.isFinite(binding.expiresAt) || binding.expiresAt <= Date.now())) throw denied();
  // Only an explicit, portable provider credential can leave the original device.
  const identity = apiKey ? digest([account.id,binding.provider,binding.baseUrl,binding.apiKey]) : account.account_key!;
  const allowed = new Set(account.models.map(model => model.id));
  return {identity, binding: {ownerId:binding.ownerId,accountId:binding.accountId,provider:binding.provider,
    baseUrl:binding.baseUrl,apiKey:binding.apiKey,upstreamAccountId:binding.upstreamAccountId,credentialKind:binding.credentialKind,
    expiresAt:binding.expiresAt,models:binding.models.filter(model => allowed.has(model.id)).map(({id,gatewayModel})=>({id,gatewayModel}))}};
}
export async function publishProviderAccountsChanged(token: string) {
  try {
    const stream = createDesktopPublicApiClient().resolveUrl('/users/me/push/notifications/stream', {});
    const url = new URL('provider-accounts-changed', stream);
    const response = await fetch(url, {
      method: 'POST', headers: createBearerAuthHeaders(token), redirect: 'error', signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel();
    if (!response.ok && response.status !== 404) console.warn('[ModelConnections] Provider revision publish failed', response.status);
  } catch {
    console.warn('[ModelConnections] Provider revision publish unavailable');
  }
}

export async function changeProviderGrant(storage: FileStorageManager, service: ModelConnectionService, account: string, device: string, fingerprint: string, revoke: boolean) {
  const owner = await currentModelOwner(storage);
  if (!/^local:[A-Za-z0-9._:-]{1,180}$/.test(account) || !/^[a-f0-9]{64}$/.test(fingerprint) || !/^[A-Za-z0-9._:-]{1,180}$/.test(device)) throw denied();
  const scope = originScope(owner,device,fingerprint);
  let changed: number;
  if (revoke) {
    await service.assertCurrentOwner();
    changed = await storage.modelConnections<number>('provider-revoke',{scope,account});
  } else {
    await enrolledKey(storage,device,fingerprint);
    const source = (await service.detectedAccounts([account])).find(value => value.id === account);
    if (!source) throw denied();
    const {identity} = await accountAccess(source);
    await service.assertCurrentOwner();
    changed = await storage.modelConnections<number>('provider-grant',{scope,account,identity});
  }
  if (changed) await publishProviderAccountsChanged(owner.token);
  return {connection_id:account,device_id:device,granted:!revoke};
}
export async function issueProviderAccounts(storage: FileStorageManager, service: ModelConnectionService,
  input: {device_id:string; fingerprint:string; nonce:string}, team?: TeamGrant): Promise<Bundle> {
  const owner = await currentModelOwner(storage);
  const recipient = await enrolledKey(storage,input.device_id,input.fingerprint,team?.teamId);
  const native = await readRemoteDeviceIdentity(storage.userDataPath);
  const scope = originScope(owner,input.device_id,input.fingerprint,team?.teamId);
  const grants = () => storage.modelConnections<Grant[]>('provider-grants',{scope});
  const revision = await storage.modelConnections<number>('provider-next-revision',{scope});
  const before = team ? [] : await grants();
  const pooled = team ? await team.readPoolAccounts() : [];
  const accounts: Granted[] = [];
  const sources = team ? (pooled.length ? await poolEligibleAccounts(storage.userDataPath, await service.detectedAccounts(pooled)) : []) : await service.detectedAccounts();
  for (const account of sources.filter(source => team ? pooled.includes(source.id) : before.some(grant => grant.account === source.id))) {
    try {
      const {identity,binding} = await accountAccess(account);
      const authorized = team
        ? account.credentialInfo?.kind !== 'api_key' && (binding.expiresAt ?? 0) > Date.now()
        : before.some(grant => grant.account === account.id && grant.identity === identity);
      if (binding.ownerId === owner.ownerId && authorized)
        accounts.push({id:account.id,binding});
    } catch { await service.assertCurrentOwner(); }
  }
  if (team) {
    if (await enrolledKey(storage,input.device_id,input.fingerprint,team.teamId) !== recipient) throw denied();
    const current = await team.readPoolAccounts();
    if (accounts.some(account => !current.includes(account.id))) throw denied();
  } else if (JSON.stringify(await grants()) !== JSON.stringify(before)) throw denied();
  const expiresAt = Date.now()+leaseMs;
  const body: GrantPayload = {owner:owner.ownerId, team:team?.teamId, accounts,
    catalog:await service.catalog(team ? sources.filter(source => accounts.some(account => account.id === source.id)) : sources)};
  const {envelope} = sealManagedDeviceEnvelope(body,recipient,{sourceDeviceId:localDevice(),targetDeviceId:input.device_id,
    employeeId:input.fingerprint,method:'POST',path:route});
  await service.assertCurrentOwner();
  const packet = {nonce:input.nonce, revision, expiresAt, envelope};
  return {...packet,signature:sign('sha256',proof(packet),native.key).toString('base64')};
}

export async function syncProviderGrants(storage: FileStorageManager, owner: Owner, peer: RegisteredModelEndpoint, assertOwner:()=>Promise<unknown>,
  request:(body:unknown)=>Promise<Response>, teamId?: string, onEmptyLease?: (expiresAt: number) => void) {
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const approved = teamId ? await approvedEnrollmentTeam(storage) : undefined;
  if (approved && approved.teamId !== teamId) throw denied();
  const nonce = randomUUID();
  const response = await request({device_id:localDevice(),fingerprint:identity.fingerprint,nonce,...(teamId ? {team_id:teamId} : {})});
  if (!response.ok || !response.body) { await response.body?.cancel(); throw denied(); }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try { for (;;) { const next = await reader.read(); if(next.done)break; size+=next.value.length; if(size>900_000)throw denied(); chunks.push(next.value); } }
  finally { await reader.cancel().catch(()=>undefined); reader.releaseLock(); }
  const packet: Bundle = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const envelope = parseManagedDeviceEnvelope(packet.envelope);
  if(packet.nonce!==nonce || !Number.isSafeInteger(packet.revision) || packet.revision<1 ||
    !Number.isSafeInteger(packet.expiresAt) || packet.expiresAt<=Date.now() || packet.expiresAt>Date.now()+leaseMs+60_000 ||
    envelope.sourceDeviceId!==peer.device_id || envelope.targetDeviceId!==localDevice() || envelope.employeeId!==identity.fingerprint ||
    envelope.path!==route || envelope.method!=='POST')throw denied();
  const key = await enrolledKey(storage,peer.device_id,peer.identity_fingerprint,teamId);
  if(!verify('sha256',proof(packet),key,Buffer.from(packet.signature,'base64')))throw denied();
  const scope = replicaScope(owner,peer.device_id,peer.identity_fingerprint,identity.fingerprint,teamId);
  const opened = openManagedDeviceEnvelope(envelope,identity.key.export({type:'pkcs8',format:'pem'}).toString(),{method:'POST',path:route});
  const payload = opened.payload as GrantPayload;
  if(payload?.team!==teamId || !payload?.owner || (payload.owner!==owner.ownerId && !(approved && desktopTeamExtension())) ||
    !Array.isArray(payload.accounts) || payload.accounts.length>128 || payload.accounts.some(account => account.binding.ownerId !== payload.owner))throw denied();
  const catalog = projectCatalog(payload.catalog);
  const projection: LocalProjection = {packet,...(teamId ? {catalog,enrollment:approved?.requestId ?? null} : {}),accounts:payload.accounts.map(({id,binding})=>({
    id,expiresAt:Math.min(binding.expiresAt??Infinity,packet.expiresAt),models:binding.models.map(model=>model.id),
  }))};
  const content = projection.accounts.length ? digest(projection) : null;
  const previous = await storage.modelConnections<Receipt|null>('provider-current-revision',{scope});
  await assertOwner();
  if(content)await writePrivateDriveRecord(file(storage,scope,content),projection);
  await assertOwner();
  const adopted = await storage.modelConnections<boolean>('provider-adopt-revision',{scope,revision:packet.revision,digest:content});
  const obsolete = adopted ? previous?.digest : content;
  if(obsolete && /^[a-f0-9]{64}$/.test(obsolete) && obsolete!==(adopted?content:previous?.digest))
    await unlink(file(storage,scope,obsolete)).catch(error=>{if(error.code!=='ENOENT')throw error;});
  if (adopted && !content) onEmptyLease?.(packet.expiresAt);
  return adopted ? catalog : undefined;
}

async function projectionFor(storage: FileStorageManager, owner: Owner, peer: RegisteredModelEndpoint, teamId?: string, note?: (reason: string) => void) {
  const allowedAccounts = async () => {
    const policy = await readProviderProjectionPolicy(storage, owner);
    return new Set(policy && policy.teamId === teamId ? policy.accounts.filter(ref => ref.deviceId === peer.device_id)
      .map(ref => ref.connectionId) : []);
  };
  const allowed = teamId ? await allowedAccounts() : undefined;
  if (allowed && !allowed.size) { note?.('grant-not-in-pool-policy'); return; }
  const approved = teamId ? await approvedEnrollmentTeam(storage) : undefined;
  if (approved && (approved.teamId !== teamId || !approved.computers.some(item => item.deviceId === localDevice()) ||
    !approved.computers.some(item => item.deviceId === peer.device_id && createHash('sha256').update(Buffer.from(item.publicKey,'base64')).digest('hex') === peer.identity_fingerprint))) { note?.('grant-peer-enrollment-mismatch'); return; }
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const scope = replicaScope(owner,peer.device_id,peer.identity_fingerprint,identity.fingerprint,teamId);
  const receipt = () => storage.modelConnections<Receipt|null>('provider-current-revision',{scope});
  const current = await receipt();
  if(!current?.digest || !/^[a-f0-9]{64}$/.test(current.digest)){ note?.('grant-receipt-missing-or-invalid'); return; }
  const copy = await readPrivateDriveRecord(file(storage,scope,current.digest)) as LocalProjection | null;
  if(!copy || digest(copy)!==current.digest || copy.packet.revision!==current.revision){ note?.('grant-copy-missing-or-revision-mismatch'); return; }
  if(copy.packet.expiresAt<=Date.now()){ note?.('grant-lease-expired'); return; }
  if (teamId && copy.enrollment !== (approved?.requestId ?? null)) { note?.('grant-enrollment-changed'); return; }
  return {copy,identity,allowed,current:async (account: string) => (await receipt())?.digest===current.digest &&
    (!teamId || (await allowedAccounts()).has(account))};
}
export async function localGrantModels(storage: FileStorageManager, owner: Owner, peer: RegisteredModelEndpoint, teamId?: string) {
  const grant = await projectionFor(storage,owner,peer,teamId);
  return new Map(grant?.copy.accounts.filter(row=>row.expiresAt>Date.now() && (!grant.allowed || grant.allowed.has(row.id)))
    .map(row=>[row.id,row.models]));
}
export async function localTeamGrantAccounts(storage: FileStorageManager, owner: Owner, peer: RegisteredModelEndpoint, teamId: string, note?: (reason: string) => void) {
  const grant = await projectionFor(storage,owner,peer,teamId,note);
  if (!grant) return [];
  return grant.copy.accounts.flatMap(account => {
    const view = grant.copy.catalog?.accounts?.find(item => item.id === account.id && item.available);
    const models = view?.models.filter(model => account.models.includes(model.id));
    if (!grant.allowed?.has(account.id)) { note?.('grant-account-not-allowed'); return []; }
    if (account.expiresAt <= Date.now()) { note?.('grant-account-expired'); return []; }
    if (!models?.length) { note?.('grant-account-catalog-unavailable'); return []; }
    return [{ id: account.id, models, expiresAt: account.expiresAt, revision: String(grant.copy.packet.revision) }];
  });
}
export async function localGrantedCredential(storage: FileStorageManager, owner: Owner, peer: RegisteredModelEndpoint, account: string, model: string, assertOwner:()=>Promise<unknown>, teamId?: string) {
  const grant = await projectionFor(storage,owner,peer,teamId);
  if(!grant)throw denied();
  const {packet} = grant.copy;
  const opened = openManagedDeviceEnvelope(packet.envelope,grant.identity.key.export({type:'pkcs8',format:'pem'}).toString(),{method:'POST',path:route});
  const payload = opened.payload as GrantPayload;
  const binding = payload.accounts.find(row=>row.id===account)?.binding;
  if(payload.team!==teamId || (payload.owner!==owner.ownerId && !(teamId && desktopTeamExtension())) || !binding || binding.ownerId!==payload.owner ||
    !binding.models.some(entry=>entry.id===model))throw denied();
  const expiresAt = Math.min(packet.expiresAt,binding.expiresAt??Infinity);
  await assertOwner();
  if(expiresAt<=Date.now() || !await grant.current(account))throw denied();
  return {...binding,ownerId:owner.ownerId,expiresAt,models:binding.models.filter(entry=>entry.id===model)};
}
