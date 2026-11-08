import { createHash, createPublicKey } from 'node:crypto';
import { container } from 'tsyringe';
import type { RemoteClientSession } from '@aglit-ai/types';
import type { RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { codexMemoryAccountOrigin } from '../provider/codex-global-memory-sharing';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam } from './personal-device-enrollment';
import { readNativeMemoryClientEnrollment, verifyPersonalMemoryClient } from './native-memory-client-enrollment';
import { RemoteSessionService } from './remote-session-service';
import { isRemoteClientLeaseRevoked } from './remote-client-revocation-lease';

export interface NativeMemoryPublisherEvidence {
  version: 1;
  ownerId: string;
  issuer: string;
  clientKeyFingerprint: string;
  sessionId: string;
  signingPublicKey: string;
  encryptionPublicKey: string;
  authenticatedAt: number;
  nativeDeviceId?: string;
  enrollment?: RemoteClientEnrollment;
}
export interface NativeMemoryPublisherPrincipal extends NativeMemoryPublisherEvidence {
  assertCurrent(): Promise<void>;
}
const denied=()=>Error('Native memory publisher unavailable');
const fingerprint=(key:string)=>createHash('sha256').update(
  createPublicKey({key:Buffer.from(key,'base64'),format:'der',type:'spki'})
    .export({format:'der',type:'spki'})).digest('hex');

async function nativeDevice(storage:FileStorageManager, fp:string,signal?:AbortSignal):Promise<string|undefined> {
  const devices=await readEnrolledAccountDevices(storage,signal);
  const team=await personalDeviceEnrollmentTeam(storage,getLocalSessionDeviceId(),devices);
  return team?.computers.find(computer=>devices.some(device=>
    device.deviceId===computer.deviceId&&device.publicKeyFingerprint===fp))?.deviceId;
}

/** Public evidence is insufficient without the original live session, current
 * owner and fresh Personal enrollment. Offline peers do not revoke a cache. */
export async function isNativeMemoryPublisherCurrent(storage:FileStorageManager,
  evidence:NativeMemoryPublisherEvidence,signal?:AbortSignal):Promise<boolean> {
  try {
    signal?.throwIfAborted();
    const owner=await currentModelOwner(storage);
    if(evidence.version!==1||owner.ownerId!==evidence.ownerId||
      codexMemoryAccountOrigin()!==evidence.issuer||
      !Number.isSafeInteger(evidence.authenticatedAt)||evidence.authenticatedAt>Date.now()+30000||
      isRemoteClientLeaseRevoked(storage.userDataPath,evidence.sessionId))return false;
    const session=await container.resolve(RemoteSessionService).getSessionById(evidence.sessionId);
    if(!session||session.status!=='active'||session.revokedAt||
      session.expiresAt&&(!Number.isFinite(Date.parse(session.expiresAt))||Date.parse(session.expiresAt)<=Date.now())||
      session.userEmail.trim().toLowerCase()!==owner.email.trim().toLowerCase()||
      session.signingPublicKey!==evidence.signingPublicKey||
      session.encryptionPublicKey!==evidence.encryptionPublicKey||
      fingerprint(evidence.signingPublicKey)!==evidence.clientKeyFingerprint)return false;
    const admitted=evidence.enrollment
      ? await verifyPersonalMemoryClient(storage,session,evidence.enrollment,owner,evidence.authenticatedAt,signal)
      : !!evidence.nativeDeviceId&&await nativeDevice(storage,evidence.clientKeyFingerprint,signal)===evidence.nativeDeviceId;
    const current=await currentModelOwner(storage);
    return !signal?.aborted&&admitted&&current.ownerId===owner.ownerId&&current.sessionId===owner.sessionId&&
      codexMemoryAccountOrigin()===evidence.issuer&&!isRemoteClientLeaseRevoked(storage.userDataPath,evidence.sessionId);
  } catch { return false; }
}

export async function createNativeMemoryPublisherPrincipal(storage:FileStorageManager,
  liveSession:RemoteClientSession,assertLiveRequest:()=>Promise<void>):Promise<NativeMemoryPublisherPrincipal> {
  await assertLiveRequest();
  const owner=await currentModelOwner(storage),issuer=codexMemoryAccountOrigin();
  if(!liveSession.signingPublicKey||!liveSession.encryptionPublicKey)throw denied();
  const clientKeyFingerprint=fingerprint(liveSession.signingPublicKey);
  const nativeDeviceId=await nativeDevice(storage,clientKeyFingerprint);
  const enrollment=nativeDeviceId?undefined:await readNativeMemoryClientEnrollment(storage,liveSession)??undefined;
  if(!nativeDeviceId&&!enrollment)throw denied();
  const evidence:NativeMemoryPublisherEvidence={version:1,ownerId:owner.ownerId,issuer,
    clientKeyFingerprint,sessionId:liveSession.sessionId,
    signingPublicKey:liveSession.signingPublicKey,encryptionPublicKey:liveSession.encryptionPublicKey,
    authenticatedAt:Date.now(),...(nativeDeviceId?{nativeDeviceId}:{}),...(enrollment?{enrollment}:{})};
  const assertCurrent=async()=>{
    await assertLiveRequest();
    const current=await currentModelOwner(storage);
    if(current.ownerId!==owner.ownerId||current.sessionId!==owner.sessionId||
      !await isNativeMemoryPublisherCurrent(storage,evidence))throw denied();
    // New operations always require a currently valid certificate.
    if(enrollment&&!await readNativeMemoryClientEnrollment(storage,liveSession))throw denied();
  };
  await assertCurrent();
  return {...evidence,assertCurrent};
}
