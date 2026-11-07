import type {Request} from 'express';
import {container} from 'tsyringe';
import {readManagedDeviceIdentity} from '@aglit-ai/crypto/managed-device-request';
import {FileStorageManager} from '../services/core/file-storage-manager';
import {readInstalledDeviceEmployee} from '../services/devices/installed-device-employee';
import {resolveLocalAttentionOwner} from '../services/remote/notification-session-scope';
import {getLocalSessionDeviceId} from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import {hasValidLocalSdkHttpAuthorization,isAuthenticatedLocalSdkRequest} from '../services/sdk/local-sdk-authorization';
import {getDevicePipelineRuntime} from '../services/core/device-pipeline-runtime';
import type {CustomerHostPipelineOwner} from '../../../../types/src/generated/runtime-api-types';

type Scope=Readonly<{deviceId:string;employeeId:string;actorEmail:string;
  deviceIdentityFingerprint:string}>;
type Principal=Readonly<{owner:CustomerHostPipelineOwner;scope:Scope;revalidate():Promise<void>}>;
const requests=new WeakMap<Request,Principal>();
const fields=['deviceId','hostBinding','vmId','runtimeSid','publicKeyFingerprint','enrollmentSha256'] as const;
const deny=():never=>{throw Error('Original enrolled host pipeline SDK scope denied');};
export const getCustomerHostPipelinePrincipal=(request:Request):Principal|undefined=>requests.get(request);

/** SDK authentication proves a native operator, never a physical host enrollment.
 * Only an independently committed custody certificate supplies that owner. */
export async function admitCustomerHostPipelineExchange(req:Request):Promise<void>{
  if(requests.has(req))return;
  async function readScope():Promise<{scope:Scope;owner:CustomerHostPipelineOwner}>{
    if(process.platform!=='win32'||!isAuthenticatedLocalSdkRequest(req)||!hasValidLocalSdkHttpAuthorization(req.headers)||
      !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??'')||
      (req.originalUrl||req.url).startsWith('/remote-access/'))return deny();
    const storage=container.resolve<FileStorageManager>('StorageManager'),deviceId=getLocalSessionDeviceId();
    const assigned=await readInstalledDeviceEmployee(storage,deviceId);
    const actorEmail=(await resolveLocalAttentionOwner(storage,deviceId))?.trim().toLowerCase();
    if(!assigned||!actorEmail)return deny();
    const identity=readManagedDeviceIdentity(storage.userDataPath,deviceId);
    if(identity.keyFingerprint!==assigned.deviceIdentityFingerprint)return deny();
    const owner=await getDevicePipelineRuntime().getCommittedPhysicalHostOwner();
    if(!owner||owner.deviceId!==deviceId||owner.publicKeyFingerprint!==identity.keyFingerprint||
      !/^customer-windows:[a-f0-9]{64}$/.test(owner.hostBinding)||!/^S-1-5-21-(?:[0-9]+-){3}[0-9]+$/.test(owner.runtimeSid)||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(owner.vmId)||!/^[a-f0-9]{64}$/.test(owner.enrollmentSha256))return deny();
    return {scope:Object.freeze({deviceId,employeeId:assigned.employeeId,actorEmail,
      deviceIdentityFingerprint:identity.keyFingerprint}),owner:Object.freeze({...owner})};
  }
  const original=await readScope();
  const principal:Principal=Object.freeze({...original,revalidate:async()=>{
    const current=await readScope();
    if(JSON.stringify(current.scope)!==JSON.stringify(original.scope)||fields.some(field=>current.owner[field]!==original.owner[field]))return deny();
  }});
  await principal.revalidate();
  requests.set(req,principal);
}
