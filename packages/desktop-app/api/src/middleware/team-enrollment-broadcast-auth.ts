import { createHash, createPublicKey, verify } from 'node:crypto';
import * as path from 'node:path';
import type { Request, Response } from 'express';
import { container } from 'tsyringe';
import { parseManagedDeviceEnvelope, openManagedDeviceEnvelope } from '@aglit-ai/crypto/managed-device-request';
import { verifyClientEnrollment, type RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { currentEnrollmentTeam } from '../services/remote/team-enrollment-trust';
import { readRemoteDeviceIdentity } from '../services/remote/remote-device-identity';
import { cacheTeamClientEnrollment } from '../services/remote/team-enrollment-broadcast';
import { RemoteRequestReplayGuard } from '../services/remote/remote-request-replay-guard';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import { receiveClientKeyRevocation } from '../services/remote/device-trust-revocation';
import { RemoteAccessService } from '../services/remote/remote-access-service';
import { prepareRemoteChannelResponse, admitPreparedRemoteChannel } from './remote-channel-principal';
import { verifyThirdPartyDeviceRequest } from '../../../../public-api/src/worker/third-party-api/device-signature-auth';

/** Private peer adapter, before viewer/tool dispatch. It never mints a client session. */
export async function authenticateTeamEnrollmentBroadcast(req: Request, res: Response): Promise<boolean> {
  const route = /^\/remote-access\/api\/teams\/([A-Za-z0-9._:-]{1,128})\/enrollment-broadcast$/.exec(req.originalUrl || req.url);
  if (!route) return false;
  const deny = (status: number) => { res.status(status).json({ error: 'team_enrollment_broadcast_denied' }); return true; };
  if (req.method !== 'POST' || !req.headers['x-aglit-device-id']) return deny(403);
  try {
    const storage = container.resolve<FileStorageManager>('StorageManager');
    const deviceId = await container.resolve<RemoteAccessService>('RemoteAccessService').getRegisteredDeviceId();
    // An unreadable roster still lets this computer receive an admission offer for itself.
    const team = await currentEnrollmentTeam(storage, deviceId, true).catch(() => null);
    const body = JSON.stringify(req.body), envelope = parseManagedDeviceEnvelope(req.body);
    // A computer outside this roster may only offer this computer a signed team admission.
    if (!team || team.teamId !== route[1] || !team.computers.some(peer => peer.deviceId === envelope.sourceDeviceId))
      return await receiveAdmissionOffer(req, res, storage, deviceId, route[1], body, envelope, deny);
    if (body.length > 1500000 || envelope.targetDeviceId !== deviceId || envelope.path !== (req.originalUrl || req.url) ||
      envelope.method !== 'POST' || envelope.employeeId !== `team:${team.teamId}:${deviceId}`) return deny(403);
    const keys = new Map(team.computers.map(peer => [peer.deviceId, peer.publicKey]));
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
    const signed = await verifyThirdPartyDeviceRequest({ request: new globalThis.Request(`https://team.invalid${envelope.path}`, { method: 'POST', headers }),
      expectedPath: envelope.path, bodySha256: createHash('sha256').update(body).digest('hex'),
      expectedSignatureVersion: 'v1', trustedPublicKeys: keys, env: {} });
    if (!signed.ok || signed.deviceId !== envelope.sourceDeviceId) return deny(403);
    const identity = await readRemoteDeviceIdentity(storage.userDataPath);
    const own = keys.get(deviceId);
    if (!own || createPublicKey(own).export({ type: 'spki', format: 'der' }).toString('base64') !== identity.publicKey) return deny(403);
    const opened = openManagedDeviceEnvelope(envelope, identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(),
      { method: 'POST', path: envelope.path });
    prepareRemoteChannelResponse(req, res, { kind: 'managed-device', requestNonce: envelope.requestId,
      sealResponse: (payload, status) => opened.response(payload, status) });
    admitPreparedRemoteChannel(req);
    const guard = new RemoteRequestReplayGuard(path.join(storage.userDataPath, 'security', 'team-enrollment-nonces'));
    await guard.cleanup();
    if (!await guard.claim(signed.deviceId, String(req.headers['x-aglit-request-nonce']), Date.now() + 300000)) return deny(409);
    const current = await currentEnrollmentTeam(storage, deviceId, true);
    if (!current || JSON.stringify(current) !== JSON.stringify(team)) return deny(403);
    if ((opened.payload as { type?: unknown })?.type === 'team_security') {
      const { receiveTeamSecurity } = await import('../services/remote/team-security');
      res.json(await receiveTeamSecurity(storage,deviceId,signed.deviceId,opened.payload)); return true;
    }
    if ((opened.payload as { type?: unknown })?.type === 'team_admission') {
      const { receiveTeamAdmissionFromPeer } = await import('../services/remote/team-admission');
      res.json(await receiveTeamAdmissionFromPeer(storage, deviceId, signed.deviceId, opened.payload)); return true;
    }
    if ((opened.payload as { type?: unknown })?.type === 'client_revocation') {
      await receiveClientKeyRevocation(storage, container.resolve(RemoteSessionService), opened.payload, signed.deviceId);
      res.json({ accepted: true });
      return true;
    }
    const value = opened.payload as { type?: unknown; certificate?: RemoteClientEnrollment };
    if (!value || Object.keys(value).sort().join(',') !== 'certificate,type' || value.type !== 'client_enrollment' ||
      !value.certificate || value.certificate.teamId !== team.teamId || value.certificate.issuerDeviceId !== signed.deviceId) return deny(403);
    const issuer = keys.get(signed.deviceId)!;
    const fingerprint = (key: string) => createHash('sha256').update(createPublicKey(key).export({ type: 'spki', format: 'der' })).digest('hex');
    const target = await verifyClientEnrollment(value.certificate, { account: value.certificate.account,
      targetDeviceId: deviceId, signingPublicKey: value.certificate.signingPublicKey,
      encryptionPublicKey: value.certificate.encryptionPublicKey, issuerFingerprint: fingerprint(issuer) }, {
      sha256: bytes => createHash('sha256').update(bytes).digest('hex'),
      verifyRsa: (key, data, signature) => verify('RSA-SHA256', Buffer.from(data),
        createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' }), Buffer.from(signature, 'base64')),
    });
    if (target !== identity.fingerprint) return deny(403);
    await cacheTeamClientEnrollment(storage, value.certificate);
    res.json({ accepted: true });
    return true;
  } catch { return deny(403); }
}

/** Joiner side of a device-signed team admission. The request is authenticated with the
 * issuer key named in the signed admission; nothing is trusted until a person approves
 * it on this computer's screen (team-admission.ts, Electron team-admission-prompt). */
async function receiveAdmissionOffer(req: Request, res: Response, storage: FileStorageManager, deviceId: string, teamId: string,
  body: string, envelope: ReturnType<typeof parseManagedDeviceEnvelope>, deny: (status: number) => boolean): Promise<boolean> {
  if (body.length > 1500000 || envelope.targetDeviceId !== deviceId || envelope.path !== (req.originalUrl || req.url) ||
    envelope.method !== 'POST' || envelope.employeeId !== `team:${teamId}:${deviceId}`) return deny(403);
  const identity = await readRemoteDeviceIdentity(storage.userDataPath);
  const opened = openManagedDeviceEnvelope(envelope, identity.key.export({ type: 'pkcs8', format: 'pem' }).toString(),
    { method: 'POST', path: envelope.path });
  const payload = opened.payload as { type?: unknown; admission?: unknown };
  if (!payload || payload.type !== 'team_admission' || Object.keys(payload).sort().join(',') !== 'admission,type') return deny(403);
  const { verifyTeamAdmission, offerTeamAdmission } = await import('../services/remote/team-admission');
  const admission = verifyTeamAdmission(payload.admission);
  if (admission.teamId !== teamId || admission.issuerDeviceId !== envelope.sourceDeviceId) return deny(403);
  const issuerKey = createPublicKey({ key: Buffer.from(admission.issuerPublicKey, 'base64'), type: 'spki', format: 'der' })
    .export({ type: 'spki', format: 'pem' }).toString();
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
  const signed = await verifyThirdPartyDeviceRequest({ request: new globalThis.Request(`https://team.invalid${envelope.path}`, { method: 'POST', headers }),
    expectedPath: envelope.path, bodySha256: createHash('sha256').update(body).digest('hex'),
    expectedSignatureVersion: 'v1', trustedPublicKeys: new Map([[admission.issuerDeviceId, issuerKey]]), env: {} });
  if (!signed.ok || signed.deviceId !== admission.issuerDeviceId) return deny(403);
  prepareRemoteChannelResponse(req, res, { kind: 'managed-device', requestNonce: envelope.requestId,
    sealResponse: (value, status) => opened.response(value, status) });
  admitPreparedRemoteChannel(req);
  const guard = new RemoteRequestReplayGuard(path.join(storage.userDataPath, 'security', 'team-enrollment-nonces'));
  await guard.cleanup();
  if (!await guard.claim(signed.deviceId, String(req.headers['x-aglit-request-nonce']), Date.now() + 300000)) return deny(409);
  res.json(await offerTeamAdmission(storage, deviceId, admission));
  return true;
}
