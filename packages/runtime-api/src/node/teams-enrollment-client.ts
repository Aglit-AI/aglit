import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import { verifyClientEnrollment, type TeamEnrollmentProposal, type RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { startDevicePairingClient, verifyDevicePairingConfirmation } from '@aglit-ai/crypto/remote-device-pairing';
import { verifyDeviceIdentityProof, type DeviceIdentityProof } from '@aglit-ai/crypto/device-identity';
import { remoteRequestProofData } from '@aglit-ai/crypto/request-proof';

/** Native keys stay on this computer. The transport supplies normal account auth. */
export function nodeTeamEnrollmentAdapter(input: {
  account: string; clientInstanceId: string; privateKey: string | KeyObject; encryptionPublicKey: string;
  request(deviceId: string, body?: Record<string, unknown>, resetChallenge?: boolean): Promise<any>;
}) {
  const signingPublicKey = createPublicKey(input.privateKey).export({ type: 'spki', format: 'der' }).toString('base64');
  const body = { clientInstanceId: input.clientInstanceId, signingPublicKey, signingKeyAlgorithm: 'RSA-SHA256',
    encryptionPublicKey: input.encryptionPublicKey, encryptionKeyAlgorithm: 'ECDH-P256' };
  const verifyBootstrap = async (payload: any, deviceId: string, fingerprint: string) => {
    await verifyDeviceIdentityProof(payload.deviceIdentityProof, { deviceId, authenticatedEmail: input.account,
      sessionId: payload.sessionId, sessionToken: payload.sessionToken, clientSigningPublicKey: signingPublicKey,
      clientEncryptionPublicKey: input.encryptionPublicKey, serverEncryptionPublicKey: payload.serverEncryptionPublicKey }, fingerprint, {
      sha256: bytes => createHash('sha256').update(bytes).digest('hex'),
    });
  };
  return {
    async requestCode(_proposal: TeamEnrollmentProposal, deviceId: string) {
      const state = await input.request(deviceId, undefined, true);
      if (!state.challenge?.challengeId) throw Error('Computer is unavailable');
    },
    async approve(proposal: TeamEnrollmentProposal, deviceId: string, code: string): Promise<RemoteClientEnrollment> {
      const state = await input.request(deviceId);
      const challengeId = state.challenge?.challengeId;
      if (!challengeId) throw Error('Open Anywhere Access on this computer and retry.');
      const pairing = await startDevicePairingClient(code, { deviceId, authenticatedEmail: input.account,
        challengeId, clientInstanceId: input.clientInstanceId, clientSigningPublicKey: signingPublicKey,
        clientEncryptionPublicKey: input.encryptionPublicKey });
      const started = await input.request(deviceId, { ...body, challengeId,
        pairing: { version: 1, stage: 'start', message: pairing.message } });
      const proof = pairing.finish(started.pairing.message);
      const payload = await input.request(deviceId, { ...body, challengeId,
        pairing: { version: 1, stage: 'finish', exchangeId: started.pairing.exchangeId, message: proof.message } });
      if (payload.authenticated !== true || !payload.clientEnrollment) throw Error('This computer has no trusted team to share enrollment with.');
      verifyDevicePairingConfirmation(proof.sessionKey, started.pairing.exchangeId,
        payload.deviceIdentityProof as DeviceIdentityProof, payload.devicePairingProof?.confirmation);
      const peer = proposal.computers.find(computer => computer.deviceId === deviceId)!;
      const fingerprint = createHash('sha256').update(Buffer.from(peer.publicKey, 'base64')).digest('hex');
      await verifyBootstrap(payload, deviceId, fingerprint);
      const certificate = payload.clientEnrollment as RemoteClientEnrollment;
      await verifyClientEnrollment(certificate, { account: input.account, signingPublicKey,
        encryptionPublicKey: input.encryptionPublicKey, targetDeviceId: deviceId, issuerFingerprint: fingerprint }, {
        sha256: bytes => createHash('sha256').update(bytes).digest('hex'),
        verifyRsa: (key, data, signature) => verify('RSA-SHA256', Buffer.from(data),
          createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' }), Buffer.from(signature, 'base64')),
      });
      if (certificate.teamId !== proposal.teamId || certificate.issuerDeviceId !== deviceId ||
        certificate.clientInstanceId !== input.clientInstanceId ||
        proposal.computers.some(peer => !certificate.computers.some(value => value.deviceId === peer.deviceId && value.publicKey === peer.publicKey)))
        throw Error('Trusted team differs from the selected team.');
      return certificate;
    },
    async activate(proposal: TeamEnrollmentProposal, approvals: RemoteClientEnrollment[], deviceId: string) {
      const certificate = approvals[0];
      const nonce = crypto.randomUUID(), timestamp = String(Date.now());
      const data = await remoteRequestProofData({ certificate, targetDeviceId: deviceId }, nonce,
        { version: '2', timestamp, method: 'POST', path: '/auth/enrollment', sessionToken: certificate.signature });
      const payload = await input.request(deviceId, { ...body,
        enrollment: { certificate, proof: { timestamp, nonce, signature: sign('RSA-SHA256', Buffer.from(data), input.privateKey).toString('base64') } } });
      if (payload.authenticated !== true) throw Error('Team activation is pending');
      await verifyBootstrap(payload, deviceId, createHash('sha256').update(Buffer.from(certificate.computers.find(peer => peer.deviceId === deviceId)!.publicKey, 'base64')).digest('hex'));
    },
  };
}
