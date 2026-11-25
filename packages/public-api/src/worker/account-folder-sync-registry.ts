import type { Context } from 'hono';
import type { PublicApiSchemaRequestBody, PublicApiSchemaResponseBody } from '@aglit-ai/types/generated/public-api-types';
import { enrolledComputerIdentity } from './computer-identity';
import { accountTeams } from './team-access-catalog';
import { publishAccountRevision } from './notification-event-state';
export type AccountFolderGroupInput = PublicApiSchemaRequestBody<'/api/users/me/folder-sync/groups/{groupId}', 'put'>;
export type AccountFolderRegistry = PublicApiSchemaResponseBody<'/api/users/me/folder-sync/groups', 'get'>;
export type AccountFolderGroup = AccountFolderRegistry['groups'][number];
export const accountFolderKey = (owner: string, group: string) => 'folder-sync:v1:'+encodeURIComponent(owner)+':'+group;
const uuid = (v: unknown): v is string => typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const id = (v: unknown): v is string => typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(v);
const projectTeamId = (v: unknown): v is string => id(v) || typeof v === 'string' && /^personal:[a-f0-9]{64}$/.test(v);
const exact = (v: unknown, keys: string[]): v is Record<string, any> => !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
export function validAccountFolderGroup(v: unknown): v is AccountFolderGroupInput {
  if(!exact(v,['name','employee_id','enabled','deleted','source','excludes','team_id'])||typeof v.name!=='string'||!v.name.trim()||v.name.length>100||
    !id(v.employee_id)||(v.team_id!==undefined&&!projectTeamId(v.team_id))||typeof v.enabled!=='boolean'||typeof v.deleted!=='boolean'||!Array.isArray(v.excludes)||v.excludes.length>64||
    v.excludes.some((p:unknown)=>typeof p!=='string'||!p||p.length>200||p.includes('\\')||p.split('/').includes('..')))return false;
  const s=v.source;
  return exact(s,['device_id','employee_id','folder_id','identity_fingerprint'])&&
    typeof s.device_id==='string'&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s.device_id)&&id(s.employee_id)&&id(s.folder_id)&&
    typeof s.identity_fingerprint==='string'&&/^[a-f0-9]{64}$/.test(s.identity_fingerprint);
}
// Owned teams contribute enrolled originals; membership in somebody else's team does not.
export async function accountFolderDeviceIds(env: Parameters<typeof accountTeams>[0], ownerId: string, email: string | undefined, personal: string[]): Promise<string[]> {
  const ids=new Set(personal);
  if(email)for(const team of await accountTeams(env,{userId:ownerId,email}))
    if(team.ownerUserId===ownerId)for(const id of team.deviceIds)ids.add(id);
  return [...ids];
}
export async function accountFolderRoster(c: Context, ownerId: string, ids: string[]) {
  const devices: AccountFolderRegistry['devices']=[];
  for(let offset=0;offset<ids.length;offset+=20){
    const rows=await Promise.all(ids.slice(offset,offset+20).map(device=>enrolledComputerIdentity(c.env,device,{requireEnabled:true})));
    for(const row of rows)if(row?.ownerUserId===ownerId)devices.push({device_id:row.deviceId,public_key:row.publicKey,identity_fingerprint:row.publicKeyFingerprint});
  }
  return devices;
}
export function acceptedFolderTeam(group: {team_id?: string;source:{device_id:string}}, teams: AccountFolderRegistry['teams']) {
  return group.team_id===undefined || teams.some(team=>team.team_id===group.team_id&&team.device_ids.includes(group.source.device_id));
}
async function accountFolderTeams(c: Context, ownerId: string, email: string|undefined, devices: AccountFolderRegistry['devices']): Promise<AccountFolderRegistry['teams']> {
  if(!email)return [];
  const enrolled=new Set(devices.map(device=>device.device_id));
  return (await accountTeams(c.env,{userId:ownerId,email})).filter(team=>team.ownerUserId===ownerId)
    .map(team=>({team_id:team.teamId,device_ids:team.deviceIds.filter(device=>enrolled.has(device))}));
}
// Group records are never deleted (deletion is a tombstone write), so an owner's set
// of group IDs only grows. One index record replaces a KV list on every registry read.
// The index is only a key directory: each group record is still read fresh, and all
// device, team and source checks below are unchanged. A sampled re-list (and a re-list
// whenever the index is missing) adds IDs a concurrent save may have dropped.
const accountFolderIndexKey = (owner: string) => 'folder-sync-index:v1:'+encodeURIComponent(owner);
const FOLDER_INDEX_RELIST_RATE = 1/20, FOLDER_INDEX_LIMIT = 4096;
async function listedAccountFolderIds(env: Context['env'], ownerId: string): Promise<string[]> {
  const prefix=accountFolderKey(ownerId,''),ids:string[]=[];let cursor:string|undefined;
  do {
    const page=await env.USER_TUNNELS.list({prefix,cursor});
    for(const k of page.keys as {name:string}[]){const group=k.name.slice(prefix.length);if(uuid(group))ids.push(group);}
    cursor=page.list_complete?undefined:page.cursor;
  }while(cursor);
  return ids;
}
async function accountFolderIds(env: Context['env'], ownerId: string, saved?: string): Promise<string[]> {
  const raw=await env.USER_TUNNELS.get(accountFolderIndexKey(ownerId),'json') as unknown;
  const indexed=Array.isArray(raw)&&raw.length<=FOLDER_INDEX_LIMIT&&raw.every(uuid)?raw as string[]:null;
  if(indexed&&(saved?indexed.includes(saved):Math.random()>=FOLDER_INDEX_RELIST_RATE))return indexed;
  let listed:string[]=[];
  // A save adds its own ID; only a missing index needs the list there.
  if(!indexed||!saved){
    try{listed=await listedAccountFolderIds(env,ownerId);}
    catch(error){if(!indexed)throw error;return indexed;}
  }
  const ids=[...new Set([...(indexed??[]),...listed,...(saved?[saved]:[])])].sort();
  if(ids.length>FOLDER_INDEX_LIMIT)throw Error('Account folder index is too large');
  // The index is only an optimization: a failed write (for example an exhausted daily
  // write quota) must not fail the read that already has a fresh list.
  if(!indexed||ids.length!==indexed.length)
    await env.USER_TUNNELS.put(accountFolderIndexKey(ownerId),JSON.stringify(ids)).catch((error: unknown)=>
      console.warn("[AccountFolderIndex] Index write failed",{error:error instanceof Error?error.name:"unknown"}));
  return ids;
}
export async function listAccountFolders(c: Context, ownerId: string, ids: string[], email?: string) {
  const devices=await accountFolderRoster(c,ownerId,ids),teams=await accountFolderTeams(c,ownerId,email,devices);
  const groups: AccountFolderRegistry['groups']=[],groupIds=await accountFolderIds(c.env,ownerId);
  for(let offset=0;offset<groupIds.length;offset+=50){
    const rows=await Promise.all(groupIds.slice(offset,offset+50).map(group=>c.env.USER_TUNNELS.get(accountFolderKey(ownerId,group),'json')));
    for(const row of rows)if(row&&uuid(row.id)&&validAccountFolderGroup(Object.fromEntries(Object.entries(row).filter(([k])=>!['id','updated_at'].includes(k))))&&acceptedFolderTeam(row,teams))groups.push(row);
  }
  return c.json({groups,devices,teams});
}
export async function saveAccountFolder(c: Context, ownerId: string, ids: string[], email?: string) {
  const groupId=c.req.param('groupId');
  if(!uuid(groupId)||Object.keys(c.req.query()).length)return c.json({error:'invalid_folder_group'},400);
  const reader=c.req.raw.body?.getReader();if(!reader)return c.json({error:'invalid_folder_group'},400);
  let size=0;const chunks:Uint8Array[]=[];
  try{for(;;){const n=await reader.read();if(n.done)break;size+=n.value.length;if(size>32768)return c.json({error:'folder_metadata_too_large'},413);chunks.push(n.value);}}
  finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  let input:unknown;
  try{const bytes=new Uint8Array(size);let p=0;for(const b of chunks){bytes.set(b,p);p+=b.length;}input=JSON.parse(new TextDecoder().decode(bytes));}catch{return c.json({error:'invalid_folder_group'},400);}
  if(!validAccountFolderGroup(input))return c.json({error:'invalid_folder_group'},400);
  const roster=await accountFolderRoster(c,ownerId,ids),source=roster.find(d=>d.device_id===input.source.device_id);
  if(!source||source.identity_fingerprint!==input.source.identity_fingerprint)return c.json({error:'original_source_owner_required'},403);
  const teams=await accountFolderTeams(c,ownerId,email,roster);
  if(!acceptedFolderTeam(input,teams))return c.json({error:'original_owned_team_source_required'},403);
  const key=accountFolderKey(ownerId,groupId),previous=await c.env.USER_TUNNELS.get(key,'json');
  if(previous&&(JSON.stringify(previous.source)!==JSON.stringify(input.source)||previous.employee_id!==input.employee_id||previous.team_id!==input.team_id))return c.json({error:'create_new_group_for_new_source'},409);
  // Index before the unchanged-save return, so retrying a save repairs a failed index write.
  // An indexed ID without a record yet is skipped on read.
  await accountFolderIds(c.env,ownerId,groupId);
  const group:AccountFolderGroup={...input,id:groupId,name:input.name.trim(),updated_at:new Date().toISOString()};
  if(previous?.id===groupId&&previous.name===group.name&&previous.enabled===group.enabled&&previous.deleted===group.deleted&&
    JSON.stringify(previous.excludes)===JSON.stringify(group.excludes))return c.json(previous);
  await c.env.USER_TUNNELS.put(key,JSON.stringify(group));
  await publishAccountRevision(c.env,ownerId,'folders');
  return c.json(group);
}
