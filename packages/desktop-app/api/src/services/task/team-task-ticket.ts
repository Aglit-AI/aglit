import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { RemoteAccessService } from '../remote/remote-access-service';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import { getManagedWorkspaceTicketAuthority, getWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { readManagedDeviceIdentity, signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import { getPublicApiBaseUrl } from '../../config/remote-config';
export const validTicketTaskId = (value:unknown):value is string => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const bootstraps = new Map<string,Promise<number>>();
export async function readTeamTicketState(storage:FileStorageManager, sourceDeviceId:string, localDeviceId:string) {
  const {workspaceId} = await resolveWorkspaceScope(storage,{});
  const source = workspaceId ? await getManagedWorkspaceTicketAuthority(storage,workspaceId,sourceDeviceId) : null;
  const local = workspaceId ? await getManagedWorkspaceTicketAuthority(storage,workspaceId,localDeviceId) : null;
  if (!source || !local || source.teamId !== local.teamId || source.manager.primaryLaptopDeviceId !== local.manager.primaryLaptopDeviceId)
    throw new Error('Configured team ticket membership required');
  await storage.get('tasks','counter:default');
  const state = await storage.taskRuntime<{initialized:boolean;highWater:number}>('ticket.state',{teamId:source.teamId,prefix:source.prefix});
  return {...state,teamId:source.teamId,prefix:source.prefix,authorityDeviceId:source.manager.primaryLaptopDeviceId};
}
export async function reserveAuthorityTicket(storage:FileStorageManager, taskId:string, sourceDeviceId:string, localDeviceId:string) {
  if (!validTicketTaskId(taskId)) throw new Error('Invalid ticket task identity');
  const {workspaceId} = await resolveWorkspaceScope(storage,{});
  const authority = workspaceId ? await getManagedWorkspaceTicketAuthority(storage,workspaceId,sourceDeviceId) : null;
  if (!authority || authority.manager.primaryLaptopDeviceId !== localDeviceId) throw new Error('Configured team ticket authority required');
  const state = await readTeamTicketState(storage,sourceDeviceId,localDeviceId);
  let seedNumber = state.highWater;
  if (!state.initialized) {
    const key = JSON.stringify([storage.userDataPath,authority.teamId]);
    let pending = bootstraps.get(key);
    if (!pending) {
      pending = (async()=>{
        const peers = (await getWorkspaceDeviceAssignments(storage,workspaceId!,localDeviceId)).filter(peer=>peer.primaryLaptopDeviceId !== localDeviceId);
        const identity = readManagedDeviceIdentity(storage.userDataPath,localDeviceId);
        const states = await Promise.all(peers.map(async peer=>{
          if (!peer.primaryLaptopPublicKey) throw new Error('Team ticket bootstrap peer not enrolled');
          const response = await signedManagedDeviceRequest({baseUrl:getPublicApiBaseUrl(),
            path:`/remote-access/api/agents/${encodeURIComponent(peer.employeeId)}/tools/execute`,method:'POST',
            deviceId:identity.deviceId,privateKey:identity.privateKey,targetDeviceId:peer.primaryLaptopDeviceId,
            targetPublicKey:peer.primaryLaptopPublicKey,body:{method:'employee/ticket-state'},timeoutMs:3500});
          const observed = response.result as Partial<typeof state>|undefined;
          if (!observed || observed.teamId !== authority.teamId || observed.prefix !== authority.prefix ||
              observed.authorityDeviceId !== localDeviceId || !Number.isSafeInteger(observed.highWater) || observed.highWater! < 0)
            throw new Error('Team ticket bootstrap state mismatch');
          return observed.highWater!;
        }));
        return Math.max(state.highWater,...states);
      })();
      bootstraps.set(key,pending);
      void pending.catch(()=>{if(bootstraps.get(key)===pending)bootstraps.delete(key);});
    }
    try {
      seedNumber = await pending;
      return await storage.taskRuntime<{ticketId:string;ticketNumber:number}>('ticket.reserve',{teamId:authority.teamId,prefix:authority.prefix,taskId,seedNumber});
    } finally {
      if (bootstraps.get(key) === pending) bootstraps.delete(key);
    }
  }
  return storage.taskRuntime<{ticketId:string;ticketNumber:number}>('ticket.reserve',{teamId:authority.teamId,prefix:authority.prefix,taskId,seedNumber});
}
export async function tryTeamTaskTicket(storage:FileStorageManager, taskId:string) {
  if (!validTicketTaskId(taskId)) return null;
  try {
    const deviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
    const {workspaceId} = await resolveWorkspaceScope(storage,{});
    const authority = deviceId && workspaceId ? await getManagedWorkspaceTicketAuthority(storage,workspaceId,deviceId) : null;
    if (!authority) return null;
    if (authority.manager.primaryLaptopDeviceId === deviceId) return await reserveAuthorityTicket(storage,taskId,deviceId,deviceId);
    const identity = readManagedDeviceIdentity(storage.userDataPath,deviceId);
    const response = await signedManagedDeviceRequest({baseUrl:getPublicApiBaseUrl(),
      path:`/remote-access/api/agents/${encodeURIComponent(authority.manager.employeeId)}/tools/execute`,method:'POST',
      deviceId:identity.deviceId,privateKey:identity.privateKey,targetDeviceId:authority.manager.primaryLaptopDeviceId,
      targetPublicKey:authority.manager.primaryLaptopPublicKey!,body:{method:'employee/ticket',taskId},timeoutMs:4000});
    const result = response.result as {ticketId?:unknown;ticketNumber?:unknown}|undefined;
    if (!result || typeof result.ticketId !== 'string' || !Number.isSafeInteger(result.ticketNumber) || result.ticketId !== `${authority.prefix}-${result.ticketNumber}`) throw new Error('Team ticket receipt mismatch');
    return {ticketId:result.ticketId,ticketNumber:result.ticketNumber as number};
  } catch { return null; } // Offline/signed-out team authority permits only the agent-local namespace.
}
