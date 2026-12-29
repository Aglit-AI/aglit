import { createHash, createPublicKey, sign, verify } from 'node:crypto';
import { container } from 'tsyringe';
import { enrollmentData, verifyClientEnrollment, teamEnrollmentHash, type RemoteClientEnrollment, type TeamEnrollmentProposal } from '@aglit-ai/crypto/remote-client-enrollment';
import { signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import { teamPeerOrigins, type TeamPeerOrigin } from './team-peer-transport';
import type { FileStorageManager } from '../core/file-storage-manager';
import { publishDeviceChange } from '../core/device-change-bus';
import { currentEnrollmentTeam } from './team-enrollment-trust';
import { approvedEnrollmentTeam } from './team-enrollment-state';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { RemoteAccessService } from './remote-access-service';
import { teamEnrollmentBroadcastPath } from './team-enrollment-route';

const database = 'security/team-security';
type Certificate = RemoteClientEnrollment & { security: { requireTwoFactor: boolean; revision: number }; teamRequestId: string };
type Ack = { deviceId: string; signature: string };
type State = { teamId: string; revision: number; requireTwoFactor: boolean; certificate: Certificate; acknowledgements: Ack[] };
type Pending = { certificate: Certificate; acknowledgements: Ack[]; delivered: string[]; role: 'coordinator' | 'forward'; phase: 'prepare' | 'commit'; cursor?:number; forwarded?:boolean };
const operations = new WeakMap<FileStorageManager, Promise<unknown>>();
function serialized<T>(storage: FileStorageManager, run: () => Promise<T>): Promise<T> {
  const result = (operations.get(storage) ?? Promise.resolve()).catch(() => undefined).then(run);
  operations.set(storage, result); return result;
}
const canonicalKey = (key: string) => createPublicKey(key.startsWith('-----BEGIN') ? key : { key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' }).export({ type: 'spki', format: 'der' }).toString('base64');
const roster = (computers: { deviceId: string; publicKey: string }[]) => JSON.stringify(computers.map(peer => [peer.deviceId, canonicalKey(peer.publicKey)]).sort((a,b) => a[0]<b[0]?-1:a[0]>b[0]?1:0));
// A committed policy covers the computers that approved it. Computers added to the
// team later do not void it; a removed or re-keyed computer does.
const rosterIncludes = (team: { deviceId: string; publicKey: string }[], approved: { deviceId: string; publicKey: string }[]) => {
  if (!Array.isArray(approved) || !approved.length) return false;
  const keys = new Map(team.map(peer => [peer.deviceId, canonicalKey(peer.publicKey)]));
  return approved.every(peer => keys.get(peer.deviceId) === canonicalKey(peer.publicKey));
};
const coordinator = (certificate: Certificate) => certificate.computers.map(peer => peer.deviceId).sort()[0];
const ackData = (certificate: Certificate, deviceId: string) => JSON.stringify(['aglit-team-security-ack-v1', certificate.teamId, certificate.teamRequestId, certificate.signature, deviceId]);
const same = (a: Certificate, b: Certificate) => a.signature === b.signature && a.teamRequestId === b.teamRequestId && enrollmentData(a,a.issuedAt) === enrollmentData(b,b.issuedAt);
const stateFor = async (storage: FileStorageManager, teamId: string, computers?:{deviceId:string;publicKey:string}[]) => {
  const saved = await storage.get<State>(database, 'current');
  return saved?.teamId === teamId && (!computers||roster(saved.certificate.computers)===roster(computers)) ? saved : undefined;
};

/** Pairing signs an explicit policy intent. Ordinary enrollment certificates cannot change policy. */
// Every saved phase is a team-security change; Console views re-read on the notice.
async function putTeamSecurity<T>(storage: FileStorageManager, database: string, key: string, value: T) {
  await storage.put(database, key, value);
  publishDeviceChange('team-security');
}

export async function verifyTeamSecurityProposal(storage: FileStorageManager, deviceId: string, proposal: TeamEnrollmentProposal, account: string) {
  teamEnrollmentHash(proposal);
  if (!proposal.security) throw Error('Explicit team security intent required');
  const team = await currentEnrollmentTeam(storage, deviceId, true);
  if (!team || team.teamId !== proposal.teamId || roster(team.computers) !== roster(proposal.computers)) throw Error('Current native team roster required');
  await container.resolve(RemoteAccessService).assertTeamSecurityAdministrator(proposal.teamId, account);
  const current = await stateFor(storage, proposal.teamId, proposal.computers);
  if (proposal.security.revision !== (current?.revision ?? 0) + 1) throw Error('Refresh team security before verifying a code');
}
export async function verifyTeamSecurityAuthorization(storage: FileStorageManager, deviceId: string, certificate: Certificate, committedProof=false) {
  if (!certificate?.security || !certificate.teamRequestId) throw Error('Code-bound team security approval required');
  teamEnrollmentHash({ teamId: certificate.teamId, requestId: certificate.teamRequestId, computers: certificate.computers, security: certificate.security });
  const team = await currentEnrollmentTeam(storage, deviceId, true);
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  if (!team || team.teamId !== certificate.teamId || roster(team.computers) !== roster(certificate.computers)) throw Error('Team roster changed; keep 2FA enabled and verify the new roster');
  const issuer = team.computers.find(peer => peer.deviceId === certificate.issuerDeviceId);
  if (!issuer) throw Error('Approval source is not a current team device');
  const fingerprint = createHash('sha256').update(Buffer.from(canonicalKey(issuer.publicKey), 'base64')).digest('hex');
  const own=certificate.computers.find(peer=>peer.deviceId===deviceId);
  if(!own||own.publicKey!==identity.publicKey)throw Error('Local security identity changed');
  if(committedProof){
    // Complete signed quorums may finish after an offline peer returns. They
    // still need the persisted local acknowledgement and current roster.
    const data=enrollmentData(certificate,certificate.issuedAt);
    if(certificate.issuedAt>Date.now()+30000||!verify('RSA-SHA256',Buffer.from(data),createPublicKey(issuer.publicKey),Buffer.from(certificate.signature,'base64')))
      throw Error('Invalid committed team security proof');
    return {team,identity};
  }
  // Device approvals do not expire, but an old request to change team security must not be replayed.
  if (certificate.expiresAt <= Date.now()) throw Error('Team security request expired');
  const target = await verifyClientEnrollment(certificate, { account: certificate.account, signingPublicKey: certificate.signingPublicKey,
    encryptionPublicKey: certificate.encryptionPublicKey, targetDeviceId: deviceId, issuerFingerprint: fingerprint }, {
    sha256: bytes => createHash('sha256').update(bytes).digest('hex'),
    verifyRsa: (key,data,signature) => verify('RSA-SHA256', Buffer.from(data), createPublicKey({ key: Buffer.from(key,'base64'),type:'spki',format:'der' }), Buffer.from(signature,'base64')),
  });
  if (target !== identity.fingerprint) throw Error('Local security destination changed');
  await container.resolve(RemoteAccessService).assertTeamSecurityAdministrator(certificate.teamId, certificate.account);
  return { team, identity };
}
function verifyAcknowledgements(certificate: Certificate, acknowledgements: Ack[]) {
  if (!Array.isArray(acknowledgements) || acknowledgements.length !== certificate.computers.length ||
      new Set(acknowledgements.map(ack => ack.deviceId)).size !== acknowledgements.length) throw Error('Every team device must acknowledge this request');
  for (const ack of acknowledgements) {
    const peer = certificate.computers.find(peer => peer.deviceId === ack.deviceId);
    if (!peer || Object.keys(ack).sort().join(',') !== 'deviceId,signature' || typeof ack.signature !== 'string' || ack.signature.length > 16384 ||
        !verify('RSA-SHA256', Buffer.from(ackData(certificate, ack.deviceId)), createPublicKey({ key: Buffer.from(peer.publicKey,'base64'),type:'spki',format:'der' }), Buffer.from(ack.signature,'base64')))
      throw Error('Invalid team device acknowledgement');
  }
}
async function prepare(storage: FileStorageManager, deviceId: string, certificate: Certificate): Promise<Ack> {
  const cached=await storage.get<{certificate:Certificate;ack:Ack}>(database,'prepared');
  if(cached&&same(cached.certificate,certificate))return cached.ack;
  const { identity } = await verifyTeamSecurityAuthorization(storage, deviceId, certificate);
  const current = await stateFor(storage, certificate.teamId, certificate.computers);
  if (current && same(current.certificate, certificate)) return current.acknowledgements.find(ack => ack.deviceId === deviceId)!;
  if (certificate.security.revision !== (current?.revision ?? 0) + 1) throw Error('Team security revision changed');
  let prepared = await storage.get<{ certificate: Certificate; ack: Ack }>(database, 'prepared');
  if(prepared&&(roster(prepared.certificate.computers)!==roster(certificate.computers)||prepared.certificate.expiresAt<=Date.now()))prepared=null;
  if (prepared && prepared.certificate.teamId === certificate.teamId && !same(prepared.certificate, certificate)) throw Error('Another team security request is pending');
  const ack = prepared?.certificate && same(prepared.certificate, certificate) ? prepared.ack : {
    deviceId, signature: sign('RSA-SHA256', Buffer.from(ackData(certificate, deviceId)), identity.key).toString('base64'),
  };
  await putTeamSecurity(storage, database, 'prepared', { certificate, ack });
  return ack;
}
async function commit(storage: FileStorageManager, deviceId: string, certificate: Certificate, acknowledgements: Ack[]) {
  await verifyTeamSecurityAuthorization(storage, deviceId, certificate,true);
  verifyAcknowledgements(certificate, acknowledgements);
  const current = await stateFor(storage, certificate.teamId, certificate.computers);
  if (current && same(current.certificate, certificate)) return;
  const prepared = await storage.get<{ certificate: Certificate }>(database, 'prepared');
  if (!prepared || !same(prepared.certificate, certificate) || certificate.security.revision !== (current?.revision ?? 0) + 1) throw Error('Matching local acknowledgement required before applying security');
  await putTeamSecurity(storage, database, 'current', { teamId: certificate.teamId, revision: certificate.security.revision,
    requireTwoFactor: certificate.security.requireTwoFactor, certificate, acknowledgements } satisfies State);
  await storage.delete(database, 'prepared');
}
async function send(storage: FileStorageManager, deviceId: string, certificate: Certificate, peerId: string,
  phase: 'forward' | 'prepare' | 'commit' | 'status' | 'recover', originForPeer: TeamPeerOrigin, acknowledgements?: Ack[]) {
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const peer = certificate.computers.find(peer => peer.deviceId === peerId);
  if (!peer) throw Error('Security peer unavailable');
  const publicKey = createPublicKey({ key: Buffer.from(peer.publicKey, 'base64'), type: 'spki', format: 'der' })
    .export({ type: 'spki', format: 'pem' }).toString();
  return signedManagedDeviceRequest({ baseUrl: originForPeer({ deviceId: peerId, publicKey }),
    path: teamEnrollmentBroadcastPath(certificate.teamId), method: 'POST',
    deviceId, privateKey: identity.key.export({type:'pkcs8',format:'pem'}).toString(), targetDeviceId: peerId,
    targetPublicKey: publicKey,
    body: { type: 'team_security', phase, certificate, ...(acknowledgements ? { acknowledgements } : {}) },
    timeoutMs: phase === 'recover' && originForPeer.privateRoutes ? 1500 : 10000 });
}
async function enqueue(storage: FileStorageManager, deviceId: string, certificate: Certificate) {
  const existing=await storage.get<Pending>(database,'pending');
  if(existing&&same(existing.certificate,certificate))return;
  await verifyTeamSecurityAuthorization(storage, deviceId, certificate);
  const current = await stateFor(storage, certificate.teamId, certificate.computers);
  if (current && same(current.certificate, certificate)) return;
  if (certificate.security.revision !== (current?.revision ?? 0) + 1) throw Error('Refresh team security before retrying');
  let pending = await storage.get<Pending>(database, 'pending');
  if(pending&&(pending.certificate.teamId!==certificate.teamId||roster(pending.certificate.computers)!==roster(certificate.computers)||(pending.phase==='prepare'&&pending.certificate.expiresAt<=Date.now()))){await storage.delete(database,'pending');pending=null;}
  if (pending && !same(pending.certificate, certificate)) throw Error('Another security change is pending; wait for every device');
  if (!pending) await putTeamSecurity(storage, database, 'pending', { certificate, acknowledgements: [], delivered: [],
    role: coordinator(certificate) === deviceId ? 'coordinator' : 'forward', phase: 'prepare' } satisfies Pending);
}
/** Already admitted, encrypted native peer channel; no UI-only bypass or plain code. */
export function receiveTeamSecurity(storage: FileStorageManager, deviceId: string, sourceDeviceId: string, value: unknown) {
  const read = value as {type?:string;phase?:string;certificate:Certificate};
  // A computer that joined after the policy was committed reads the complete signed
  // proof from a current peer and verifies it itself (adoptTeamSecurity).
  if (read?.type === 'team_security' && read.phase === 'share') return (async () => {
    const share = value as { teamId?: unknown };
    if (Object.keys(share).sort().join(',') !== 'phase,teamId,type' || typeof share.teamId !== 'string') throw Error('Invalid share request');
    const current = await storage.get<State>(database, 'current');
    const team = await currentEnrollmentTeam(storage, deviceId, 'required');
    if (!current || !team || current.teamId !== share.teamId || team.teamId !== share.teamId ||
        !team.computers.some(peer => peer.deviceId === sourceDeviceId) ||
        !rosterIncludes(team.computers, current.certificate.computers)) return { accepted: false };
    return { accepted: true, certificate: current.certificate, acknowledgements: current.acknowledgements };
  })();
  if (read?.type === 'team_security' && read.phase === 'recover') return (async () => {
    if (Object.keys(read).sort().join(',') !== 'certificate,phase,type') throw Error('Invalid recovery request');
    const cert = read.certificate;
    const current = await stateFor(storage, cert.teamId, cert.computers);
    if (!current || !same(current.certificate, cert)) return { accepted: false };
    const team = await currentEnrollmentTeam(storage, deviceId, 'required');
    if (!team || team.teamId !== cert.teamId || roster(team.computers) !== roster(cert.computers) ||
        !team.computers.some(peer => peer.deviceId === sourceDeviceId)) throw Error('Unknown recovery peer');
    return { accepted: true, acknowledgements: current.acknowledgements };
  })();
  if(read?.type==='team_security'&&read.phase==='status')return (async()=>{
    if(Object.keys(read).sort().join(',')!=='certificate,phase,type'||sourceDeviceId!==read.certificate.issuerDeviceId||deviceId!==coordinator(read.certificate))throw Error('Invalid security status scope');
    const pending=await storage.get<Pending>(database,'pending'),current=await stateFor(storage,read.certificate.teamId,read.certificate.computers);
    if(!(pending&&same(pending.certificate,read.certificate))&&!(current&&same(current.certificate,read.certificate)))throw Error('Security request unavailable');
    return {accepted:true,status:await teamSecurityStatus(storage,deviceId,read.certificate.teamId)};
  })();
  return serialized(storage, async () => {
    const body = value as { type: string; phase: string; certificate: Certificate; acknowledgements?: Ack[] };
    if (!body || body.type !== 'team_security' || !['forward','prepare','commit'].includes(body.phase) ||
      Object.keys(body).sort().join(',') !== (body.phase === 'commit' ? 'acknowledgements,certificate,phase,type' : 'certificate,phase,type')) throw Error('Invalid team security message');
    const certificate = body.certificate;
    if (body.phase === 'forward') {
      if (sourceDeviceId !== certificate.issuerDeviceId || deviceId !== coordinator(certificate)) throw Error('Invalid security coordinator');
      await enqueue(storage, deviceId, certificate); return { accepted: true };
    }
    if (sourceDeviceId !== coordinator(certificate)) throw Error('Only the original coordinator may apply this request');
    if (body.phase === 'prepare') return { accepted: true, acknowledgement: await prepare(storage, deviceId, certificate) };
    await commit(storage, deviceId, certificate, body.acknowledgements!);
    return { accepted: true };
  });
}
async function deliver(storage: FileStorageManager, deviceId: string) {
  const pending = await storage.get<Pending>(database, 'pending');
  if (!pending) return;
  const certificate = pending.certificate;
  // An expired proposal cannot be prepared again.
  // Keep prepared acknowledgements and committed deliveries for reconnect recovery.
  if (pending.phase === 'prepare' && certificate.expiresAt <= Date.now()) {
    await storage.delete(database, 'pending');
    return;
  }
  await verifyTeamSecurityAuthorization(storage, deviceId, certificate,pending.phase==='commit');
  // Resolve one proof-bound route set for all deliveries in this pass.
  let origins: Promise<TeamPeerOrigin> | undefined;
  const peerOrigins = () => origins ??= teamPeerOrigins(storage, certificate.teamId);
  if (pending.role === 'forward') {
    const state = await stateFor(storage, certificate.teamId, certificate.computers);
    if (state && same(state.certificate, certificate)) { await storage.delete(database,'pending'); return; }
    const reply = await send(storage, deviceId, certificate, coordinator(certificate), pending.forwarded?'status':'forward', await peerOrigins());
    if(reply.accepted===true)pending.forwarded=true;
    const status=reply.status as {pending?:{acknowledged?:unknown}}|undefined;
    const count=Number(status?.pending?.acknowledged);
    if (Number.isInteger(count)&&count>=0&&count<=certificate.computers.length) (pending as Pending & { acknowledgedCount?:number }).acknowledgedCount = count;
    await putTeamSecurity(storage, database,'pending',pending);
    return;
  }
  if (pending.phase === 'prepare') {
    if (!pending.acknowledgements.some(ack => ack.deviceId === deviceId)) pending.acknowledgements.push(await prepare(storage, deviceId, certificate));
    const peers = certificate.computers.filter(peer => !pending.acknowledgements.some(ack => ack.deviceId === peer.deviceId));
    const batch=Array.from({length:Math.min(4,peers.length)},(_,index)=>peers[((pending.cursor??0)+index)%peers.length]);
    pending.cursor=((pending.cursor??0)+batch.length)%Math.max(1,peers.length);
    await Promise.all(batch.map(async peer => {
      try { const reply = await send(storage,deviceId,certificate,peer.deviceId,'prepare',await peerOrigins());
        const ack=reply.acknowledgement as Ack|undefined;
        if (reply.accepted===true&&ack?.deviceId===peer.deviceId&&typeof ack.signature==='string'&&ack.signature.length<=16384&&
          verify('RSA-SHA256',Buffer.from(ackData(certificate,peer.deviceId)),createPublicKey({key:Buffer.from(peer.publicKey,'base64'),type:'spki',format:'der'}),Buffer.from(ack.signature,'base64'))) pending.acknowledgements.push(ack);
      } catch { /* Exact signed request remains pending. Never count an offline peer. */ }
    }));
    await putTeamSecurity(storage, database,'pending',pending);
    if (pending.acknowledgements.length !== certificate.computers.length) return;
    verifyAcknowledgements(certificate,pending.acknowledgements);
    pending.phase = 'commit'; pending.cursor=0; await putTeamSecurity(storage, database,'pending',pending);
  }
  await commit(storage,deviceId,certificate,pending.acknowledgements);
  if (!pending.delivered.includes(deviceId)) pending.delivered.push(deviceId);
  const remaining = certificate.computers.filter(peer => !pending.delivered.includes(peer.deviceId));
  const batch=Array.from({length:Math.min(4,remaining.length)},(_,index)=>remaining[((pending.cursor??0)+index)%remaining.length]);
  pending.cursor=((pending.cursor??0)+batch.length)%Math.max(1,remaining.length);
  await Promise.all(batch.map(async peer => {
    try { if ((await send(storage,deviceId,certificate,peer.deviceId,'commit',await peerOrigins(),pending.acknowledgements)).accepted === true) pending.delivered.push(peer.deviceId); }
    catch { /* Replay the same complete quorum after reconnect; do not mint another request. */ }
  }));
  if (pending.delivered.length === certificate.computers.length) await storage.delete(database,'pending');
  else await putTeamSecurity(storage, database,'pending',pending);
}
const recoveryCursor = new WeakMap<FileStorageManager, { signature: string; next: number; retryAt: number; privateRuns: number }>();

const supersededRecovery = new WeakMap<FileStorageManager, string>();
// Every committed change contains this device's acknowledgement. A returning
// participant can obtain the complete proof from any current peer holding it.
async function recoverPreparedSecurity(storage: FileStorageManager, deviceId: string, privateOnly: boolean) {
  const prepared = await storage.get<{ certificate: Certificate }>(database, 'prepared');
  if (!prepared) {
    recoveryCursor.delete(storage);
    supersededRecovery.delete(storage);
    return;
  }
  const cert = prepared.certificate;
  const peers = cert.computers.filter(peer => peer.deviceId !== deviceId)
    .sort((left, right) => left.deviceId < right.deviceId ? -1 : left.deviceId > right.deviceId ? 1 : 0);
  if (!peers.length) return;
  const now = Date.now();
  const previous = recoveryCursor.get(storage);
  if (previous?.signature === cert.signature && previous.retryAt > now) return;
  // A change prepared for a roster the server has since replaced can never commit with
  // this roster. Once a signed read has shown that, asking again changes nothing until
  // the locally approved roster does; without this a computer holding such a record
  // read its membership from the server every 30 seconds, all day (Production, 2026-12-23).
  const approvedKey = async () => {
    const approved = await approvedEnrollmentTeam(storage);
    return JSON.stringify([cert.signature, approved?.teamId ?? null, approved?.requestId ?? null, approved ? roster(approved.computers) : null]);
  };
  const superseded = supersededRecovery.get(storage);
  if (superseded && superseded === await approvedKey()) return;
  const earlier = previous?.signature === cert.signature ? previous : undefined;
  const attempt = { signature: cert.signature, next: earlier?.next ?? 0,
    privateRuns: earlier?.privateRuns ?? 0, retryAt: now + 30_000 };
  recoveryCursor.set(storage, attempt);
  const team = await currentEnrollmentTeam(storage, deviceId, 'required');
  if (!team || team.teamId !== cert.teamId || roster(team.computers) !== roster(cert.computers)) {
    // The read above has reconciled the approved roster; remember that answer for it.
    supersededRecovery.set(storage, await approvedKey());
    console.warn('[TeamSecurity] Prepared security change does not match the current team roster; waiting for a roster change',
      { teamId: cert.teamId, currentTeamId: team?.teamId ?? null });
    return;
  }
  supersededRecovery.delete(storage);
  const originForPeer = await teamPeerOrigins(storage, cert.teamId);
  if (privateOnly && !originForPeer.privateRoutes) return;
  // Reuse one discovery on the private network. Keep the hosted relay's
  // existing rate and stop on the first peer with an admissible quorum.
  const limit = originForPeer.privateRoutes ? Math.min(4, peers.length) : 1;
  if (originForPeer.privateRoutes) {
    // Uncommitted preparations can persist while devices are offline. Back off
    // within this runtime; a new preparation or runtime starts with a fresh read.
    attempt.retryAt = now + Math.min(30_000 * 2 ** attempt.privateRuns, 300_000);
    attempt.privateRuns = Math.min(attempt.privateRuns + 1, 4);
  }
  for (let index = 0; index < limit; index += 1) {
    const peer = peers[attempt.next % peers.length];
    attempt.next += 1;
    try {
      const result = await send(storage, deviceId, cert, peer.deviceId, 'recover', originForPeer);
      if (result.accepted !== true || !Array.isArray(result.acknowledgements)) continue;
      const acknowledgements = result.acknowledgements as Ack[];
      await serialized(storage, () => commit(storage, deviceId, cert, acknowledgements));
      return;
    } catch { /* Try another enrolled computer with the same locally prepared request. */ }
  }
}

const activeRecoveries = new WeakMap<FileStorageManager, Promise<void>>();

export function recoverTeamSecurity(storage: FileStorageManager, deviceId: string, reconnected = false) {
  const active = activeRecoveries.get(storage);
  if (active) return active;
  if (reconnected) {
    recoveryCursor.delete(storage);
    adoptionCheckAt.delete(storage);
    adoptionRetry.delete(storage);
  }
  const operation = recoverPreparedSecurity(storage, deviceId, reconnected).finally(() => {
    activeRecoveries.delete(storage);
  });
  activeRecoveries.set(storage, operation);
  return operation;
}

const adoptionCheckAt = new WeakMap<FileStorageManager, number>();
const adoptionRetry = new WeakMap<FileStorageManager, { roster: string; failures: number; after: number }>();

/** A computer that joins a team adopts the team's committed policy. The proof is
 * self-verifying: the issuer and every approving computer must be current team
 * computers with the same keys this device trusts, so the relaying peer adds no trust. */
async function adoptTeamSecurity(storage: FileStorageManager, deviceId: string) {
  const now = Date.now();
  if ((adoptionCheckAt.get(storage) ?? 0) > now) return;
  adoptionCheckAt.set(storage, now + 60_000);
  // A computer that already holds its approved team's policy has nothing to adopt,
  // so it asks the account server nothing. Both values are local.
  const approved = await approvedEnrollmentTeam(storage);
  if (approved && (await storage.get<State>(database, 'current'))?.teamId === approved.teamId) {
    adoptionRetry.delete(storage);
    return;
  }
  const team = await currentEnrollmentTeam(storage, deviceId, true);
  if (!team || (await storage.get<State>(database, 'current'))?.teamId === team.teamId) {
    adoptionRetry.delete(storage);
    return;
  }
  // Back off only repeated searches for a missing policy. A changed roster
  // or a reconnect gets a fresh attempt. Commit and revocation run separately.
  const signature = createHash('sha256').update(JSON.stringify([deviceId, team.teamId, roster(team.computers)])).digest('hex');
  const previous = adoptionRetry.get(storage);
  const sameRoster = previous?.roster === signature;
  if (sameRoster && previous.after > now) return;
  const failures = sameRoster ? Math.min(4, previous.failures + 1) : 1;
  const delay = Math.min(300_000, 60_000 * 2 ** (failures - 1));
  adoptionRetry.set(storage, { roster: signature, failures, after: now + delay });
  const peers = team.computers.filter(peer => peer.deviceId !== deviceId);
  if (!peers.length) return;
  const originForPeer = await teamPeerOrigins(storage, team.teamId);
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const privateKey = identity.key.export({ type: 'pkcs8', format: 'pem' }).toString();
  for (const peer of peers) {
    try {
      const reply = await signedManagedDeviceRequest({ baseUrl: originForPeer(peer),
        path: teamEnrollmentBroadcastPath(team.teamId), method: 'POST', deviceId, privateKey,
        targetDeviceId: peer.deviceId, targetPublicKey: peer.publicKey,
        body: { type: 'team_security', phase: 'share', teamId: team.teamId }, timeoutMs: 10000 });
      if (reply.accepted !== true) continue;
      const certificate = reply.certificate as Certificate;
      const acknowledgements = reply.acknowledgements as Ack[];
      if (!certificate?.security || typeof certificate.security.requireTwoFactor !== 'boolean' ||
          !Number.isSafeInteger(certificate.security.revision) || certificate.security.revision < 1 ||
          !certificate.teamRequestId || certificate.teamId !== team.teamId) continue;
      teamEnrollmentHash({ teamId: certificate.teamId, requestId: certificate.teamRequestId,
        computers: certificate.computers, security: certificate.security });
      if (!rosterIncludes(team.computers, certificate.computers)) continue;
      const issuer = team.computers.find(computer => computer.deviceId === certificate.issuerDeviceId);
      if (!issuer || certificate.issuedAt > Date.now() + 30000 ||
          !verify('RSA-SHA256', Buffer.from(enrollmentData(certificate, certificate.issuedAt)),
            createPublicKey(issuer.publicKey), Buffer.from(certificate.signature, 'base64'))) continue;
      verifyAcknowledgements(certificate, acknowledgements);
      const adopted = await serialized(storage, async () => {
        const latest = await storage.get<State>(database, 'current');
        if (latest?.teamId === team.teamId) return false;
        const fresh = await currentEnrollmentTeam(storage, deviceId);
        if (!fresh || fresh.teamId !== team.teamId || !rosterIncludes(fresh.computers, certificate.computers)) return false;
        await putTeamSecurity(storage, database, 'current', { teamId: team.teamId, revision: certificate.security.revision,
          requireTwoFactor: certificate.security.requireTwoFactor, certificate, acknowledgements } satisfies State);
        return true;
      });
      if (adopted) console.info('[TeamSecurity] Adopted committed team policy', {
        teamId: team.teamId, fromDeviceId: peer.deviceId, requireTwoFactor: certificate.security.requireTwoFactor });
      return;
    } catch { /* Older or offline peers cannot share; try the next current computer. */ }
  }
}

export async function retryTeamSecurity(storage: FileStorageManager, deviceId: string) {
  await Promise.allSettled([
    serialized(storage, () => deliver(storage, deviceId)),
    recoverTeamSecurity(storage, deviceId),
    adoptTeamSecurity(storage, deviceId),
    import('./team-admission').then(module => module.deliverTeamAdmissions(storage, deviceId)),
  ]);
}
export function applyTeamSecurity(storage: FileStorageManager, deviceId: string, certificate: Certificate) {
  return serialized(storage, async () => {
    if (certificate.issuerDeviceId !== deviceId) throw Error('Send the verified request to its original approving device');
    const pending = await storage.get<Pending>(database,'pending');
    const current = await stateFor(storage, certificate.teamId, certificate.computers);
    if (!(pending&&same(pending.certificate,certificate)) && !(current && same(current.certificate,certificate)) && Date.now()-certificate.issuedAt > 300000) throw Error('Verify a fresh device code for this security change');
    await enqueue(storage,deviceId,certificate);
    await deliver(storage,deviceId).catch(() => undefined);
    return teamSecurityStatus(storage,deviceId,certificate.teamId);
  });
}
export async function teamSecurityStatus(storage: FileStorageManager, deviceId: string, teamId: string) {
  const team = await currentEnrollmentTeam(storage,deviceId,true);
  if (!team || team.teamId !== teamId) throw Error('Select an enrolled device in this team');
  const current = await stateFor(storage,teamId,team.computers), savedPending = await storage.get<Pending>(database,'pending');
  const pending=savedPending&&savedPending.certificate.teamId===teamId&&roster(savedPending.certificate.computers)===roster(team.computers)&&!(savedPending.phase==='prepare'&&savedPending.certificate.expiresAt<=Date.now())?savedPending:undefined;
  const revision = current?.revision ?? 0;
  return { action: 'team_security', teamId, deviceId, requireTwoFactor: await teamSecurityRequired(storage,deviceId), revision,
    pending: pending?.certificate.teamId === teamId ? { requestId:pending.certificate.teamRequestId,
      requireTwoFactor:pending.certificate.security.requireTwoFactor, acknowledged:(pending as Pending & {acknowledgedCount?:number}).acknowledgedCount ?? pending.acknowledgements.length,
      total:pending.certificate.computers.length, phase:pending.phase } : null,
    proposal: { teamId,requestId:crypto.randomUUID(),computers:team.computers.map(peer=>({deviceId:peer.deviceId,publicKey:canonicalKey(peer.publicKey)})) } satisfies TeamEnrollmentProposal };
}
// Log transitions only. Never log membership, key material or the challenge.
const lastDecision = new WeakMap<FileStorageManager, string>();
async function teamSecurityDecision(storage: FileStorageManager, deviceId: string, retry = false) {
  try {
    const current = await storage.get<State>(database,'current');
    if (!current) return 'no_policy';
    if (current.requireTwoFactor !== false) return 'enabled';
    const prepared = await storage.get<{ certificate: Certificate }>(database, 'prepared');
    // This device's acknowledgement lets the team commit an increase in
    // security while this device is offline. Require 2FA while it catches up.
    if (prepared?.certificate.teamId === current.teamId && prepared.certificate.security.requireTwoFactor &&
        prepared.certificate.security.revision === current.revision + 1) return 'pending_enable';
    const team = await currentEnrollmentTeam(storage, deviceId, retry ? 'required' : false);
    // A transient membership refusal can withhold even this computer. Allow one
    // signed recovery read, rechecking the policy and any pending increase first.
    if (!team) return 'roster_unavailable';
    if (team.teamId !== current.teamId) return 'team_changed';
    return rosterIncludes(team.computers, current.certificate.computers) ? 'disabled' : 'approver_changed';
  } catch { return 'policy_unavailable'; }
}

export async function teamSecurityRequired(storage: FileStorageManager, deviceId: string): Promise<boolean> {
  let decision = await teamSecurityDecision(storage, deviceId);
  if (decision === 'roster_unavailable') decision = await teamSecurityDecision(storage, deviceId, true);
  if (lastDecision.get(storage) !== decision) {
    lastDecision.set(storage, decision);
    console.info('[TeamSecurity] Device verification decision', { decision });
  }
  return decision !== 'disabled';
}
