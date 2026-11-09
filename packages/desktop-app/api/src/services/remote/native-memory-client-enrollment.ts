import fs from 'node:fs';
import path from 'node:path';
import { createHash, createPublicKey, verify } from 'node:crypto';
import type { RemoteClientSession } from '@aglit-ai/types';
import { enrollmentData, type RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam } from './personal-device-enrollment';

const database = 'security/native-memory-client-enrollment';
const key = (id: string) => createHash('sha256').update(id).digest('hex');
const email = (value: string) => value.trim().toLowerCase();
type Receipt = { version: 1; ownerId: string; sessionId: string; certificate: RemoteClientEnrollment };
export type NativeMemoryEnrollmentFailure='client_binding'|'personal_team'|'roster'|'certificate'|'expired'|'owner_changed'|'receipt_missing'|'receipt_owner'|'lookup';
type EnrollmentFailureObserver=(reason:NativeMemoryEnrollmentFailure)=>void;
export function recordNativeMemoryEnrollmentRefresh(storage:FileStorageManager,stage:'client_instance'|'team'|'certificate'|'remember'|'complete'|`remember_${NativeMemoryEnrollmentFailure}`) {
  try {
    const directory=path.join(storage.userDataPath,'logs'),stat=fs.lstatSync(directory);
    if(!stat.isDirectory()||stat.isSymbolicLink()||typeof process.getuid==='function'&&stat.uid!==process.getuid())return;
    const file=path.join(directory,'native-memory-enrollment-refresh-v1.json');
    if(fs.existsSync(file)){const prior=fs.lstatSync(file);if(!prior.isFile()||prior.isSymbolicLink()||prior.nlink!==1||typeof process.getuid==='function'&&prior.uid!==process.getuid())return;}
    const at=Date.now(),temporary=file+'.'+process.pid+'.'+at+'.tmp';
    fs.writeFileSync(temporary,JSON.stringify({version:1,pid:process.pid,stage,at}),{flag:'wx',mode:0o600});fs.renameSync(temporary,file);
  }catch{ /* Closed diagnostics never affect authentication. */ }
}

/** Recheck the original certificate against today's Personal roster, never its
 * self-reported issuer or a generic viewer's account claim. The active session
 * supplies the exact client signing/encryption keys whose possession was proved. */
export async function verifyPersonalMemoryClient(storage: FileStorageManager, session: RemoteClientSession,
  certificate: RemoteClientEnrollment, owner: Awaited<ReturnType<typeof currentModelOwner>>, authenticatedAt = Date.now(), signal?:AbortSignal, failure?:EnrollmentFailureObserver) {
  const fail=(reason:NativeMemoryEnrollmentFailure)=>{failure?.(reason);return false;};
  if (!session.signingPublicKey || !session.encryptionPublicKey || !owner.email ||
      email(session.userEmail) !== email(owner.email) || certificate.signingKeyAlgorithm !== session.signingKeyAlgorithm ||
      JSON.stringify(certificate).length > 65536) return fail('client_binding');
  const own = getLocalSessionDeviceId(), devices = await readEnrolledAccountDevices(storage,signal);
  const team = await personalDeviceEnrollmentTeam(storage, own, devices);
  if (!team || certificate.teamId !== team.teamId) return fail('personal_team');
  const admitted = new Set(team.computers.map(device => device.deviceId));
  const issuer = devices.find(device => device.deviceId === certificate.issuerDeviceId && admitted.has(device.deviceId));
  const target = devices.find(device => device.deviceId === own && admitted.has(device.deviceId));
  if (!issuer || !target) return fail('roster');
  const fingerprint = (encoded: string) => createHash('sha256')
    .update(createPublicKey({key:Buffer.from(encoded,'base64'),format:'der',type:'spki'})
      .export({type:'spki',format:'der'})).digest('hex');
  let data:string;
  try{data=enrollmentData(certificate,authenticatedAt);}
  catch{return fail(typeof certificate.expiresAt==='number'&&certificate.expiresAt<authenticatedAt?'expired':'certificate');}
  const admittedTarget = certificate.computers.find(device=>device.deviceId===own);
  const issuerKey=createPublicKey({key:Buffer.from(certificate.issuerPublicKey,'base64'),format:'der',type:'spki'});
  if(certificate.account!==email(owner.email)||certificate.signingPublicKey!==session.signingPublicKey||
    certificate.encryptionPublicKey!==session.encryptionPublicKey||
    fingerprint(certificate.issuerPublicKey)!==issuer.publicKeyFingerprint||
    !admittedTarget||fingerprint(admittedTarget.publicKey)!==target.publicKeyFingerprint||
    issuerKey.asymmetricKeyType!=='rsa'||(issuerKey.asymmetricKeyDetails?.modulusLength??0)<2048||
    !verify('RSA-SHA256',Buffer.from(data),issuerKey,Buffer.from(certificate.signature,'base64')))return fail('certificate');
  const current = await currentModelOwner(storage);
  return current.ownerId === owner.ownerId &&
    current.sessionId === owner.sessionId && email(current.email) === email(owner.email) && getLocalSessionDeviceId() === own
    || fail('owner_changed');
}

/** Called only after existing mutual pairing, signed session resume, or verified
 * enrollment succeeds. Optional delivery never changes authentication outcomes.
 * Persist only public signed evidence, not bearer tokens or private keys. */
export async function rememberNativeMemoryClientEnrollment(storage: FileStorageManager,
  session: RemoteClientSession, certificate: RemoteClientEnrollment | null, failure?:EnrollmentFailureObserver) {
  try {
    if (!certificate || !session.sessionId) return;
    const owner = await currentModelOwner(storage);
    if (!await verifyPersonalMemoryClient(storage,session,certificate,owner,Date.now(),undefined,failure)) return;
    await storage.put<Receipt>(database,key(session.sessionId),{
      version:1,ownerId:owner.ownerId,sessionId:session.sessionId,certificate,
    });
  } catch { /* A failed optional receipt grants no memory access or new session. */ }
}

/** Caller must first validate the live remote session token and request proof.
 * Revocation, account switches, expired certificates and removed/rotated native
 * issuer keys fail closed; a stored receipt is never sufficient on its own. */
export async function readNativeMemoryClientEnrollment(storage: FileStorageManager,
  session: RemoteClientSession, failure?:EnrollmentFailureObserver): Promise<RemoteClientEnrollment|null> {
  try {
    const owner = await currentModelOwner(storage);
    let receipt = await storage.get<Receipt>(database,key(session.sessionId));
    if (!receipt && session.signingPublicKey && session.encryptionPublicKey) {
      // A normal authenticated session rotation does not rotate the native client's
      // keys. Certificates authorize those exact keys, not the old session ID.
      // Reuse only original-owner public evidence; all live certificate/roster
      // checks below still apply before this session can access any memories.
      const receiptKeys = await storage.list(database);
      if (receiptKeys.length <= 512) {
        for (const receiptKey of receiptKeys) {
          const candidate = await storage.get<Receipt>(database,receiptKey);
          if (candidate?.version !== 1 || candidate.ownerId !== owner.ownerId ||
              candidate.certificate?.signingPublicKey !== session.signingPublicKey ||
              candidate.certificate?.encryptionPublicKey !== session.encryptionPublicKey ||
              candidate.certificate.signingKeyAlgorithm !== session.signingKeyAlgorithm ||
              !(candidate.certificate.expiresAt > Date.now())) continue;
          if (!await verifyPersonalMemoryClient(storage,session,candidate.certificate,owner)) continue;
          receipt = { ...candidate, sessionId: session.sessionId };
          await storage.put<Receipt>(database,key(session.sessionId),receipt);
          break;
        }
      }
    }
    if(!receipt||receipt.version!==1||!receipt.certificate){failure?.('receipt_missing');return null;}
    if(receipt.ownerId!==owner.ownerId||receipt.sessionId!==session.sessionId){failure?.('receipt_owner');return null;}
    return await verifyPersonalMemoryClient(storage,session,receipt.certificate,owner,Date.now(),undefined,failure)
      ? receipt.certificate : null;
  } catch { failure?.('lookup');return null; }
}

export async function isEnrolledNativeMemoryClient(storage: FileStorageManager,
  session: RemoteClientSession, failure?:EnrollmentFailureObserver): Promise<boolean> {
  return !!await readNativeMemoryClientEnrollment(storage,session,failure);
}
