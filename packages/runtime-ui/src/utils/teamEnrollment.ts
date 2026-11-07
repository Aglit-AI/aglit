import { createTeamEnrollmentClient, type TeamEnrollmentProgress } from '@aglit-ai/runtime-api/provider/teams';
import { teamEnrollmentHash, verifyClientEnrollment, type TeamEnrollmentProposal, type RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { authenticateRemoteDevicePairing, verifyRemoteBootstrapIdentity, getOrCreateRemoteEnrollmentKeys } from '@aglit-ai/public-api-client/browser-device-identity';
import { createRemoteBootstrapNonce, openPublicApiSecurityBootstrapResponse } from '@aglit-ai/public-api-client/browser-remote-session-manager';
import { isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { getRemoteSessionClientId } from '../config/api';
import { fetchRemoteAuthenticatedAccountEmail } from './remoteAuthenticatedAccount';
import { checkRemoteSurfaceAuth, authenticateRemoteSurface } from './remoteSurfaceAuthApi';

export async function enrollTeamComputers(proposal: TeamEnrollmentProposal, codes: string | Record<string, string>,
  progress?: TeamEnrollmentProgress, save?: (progress: TeamEnrollmentProgress) => Promise<void>) {
  if (isNativeRemoteSessionContext()) throw Error('Use Console in a desktop browser to connect team computers. Your phone keys remain in its secure storage.');
  const account = await fetchRemoteAuthenticatedAccountEmail();
  if (!account) throw Error('Sign in to connect team computers.');
  const clientInstanceId = getRemoteSessionClientId();
  const keys = await getOrCreateRemoteEnrollmentKeys(account, clientInstanceId);
  const signing = keys.signing, encryption = keys.encryption;
  const body = { clientInstanceId, signingPublicKey: signing.publicKeyBase64,
    signingKeyAlgorithm: signing.algorithm, encryptionPublicKey: encryption.publicKeyBase64, encryptionKeyAlgorithm: 'ECDH-P256' };
  const assertCurrent = async () => {
    const current = await getOrCreateRemoteEnrollmentKeys(account, clientInstanceId);
    if (await fetchRemoteAuthenticatedAccountEmail() !== account || getRemoteSessionClientId() !== clientInstanceId ||
      current.signing.publicKeyBase64 !== body.signingPublicKey || current.encryption.publicKeyBase64 !== body.encryptionPublicKey)
      throw Error('Account or client identity changed. Restart team connection.');
  };
  const verify = async (payload: any, deviceId: string) => {
    if (payload?.authenticated !== true || !payload.sessionId || !payload.sessionToken || !payload.serverEncryptionPublicKey)
      throw Error('Computer did not return a complete authenticated response');
    const identity = await verifyRemoteBootstrapIdentity(payload, { deviceId, authenticatedEmail: account,
      identityScope: JSON.stringify([account, deviceId]), sessionId: payload.sessionId, sessionToken: payload.sessionToken,
      clientSigningPublicKey: body.signingPublicKey, clientEncryptionPublicKey: body.encryptionPublicKey,
      serverEncryptionPublicKey: payload.serverEncryptionPublicKey });
    await assertCurrent();
    return identity.verifiedIdentityFingerprint;
  };
  return createTeamEnrollmentClient({ save,
    async requestCode(_candidate, deviceId) {
      await assertCurrent();
      const state = await checkRemoteSurfaceAuth({ deviceId, pairDevice: true, includeRemoteSessionToken: false, timeoutMs: 2000, resetChallenge: true });
      if (!(state.payload?.challenge as { challengeId?: string })?.challengeId) throw Error('Computer is unavailable');
    },
    async approve(candidate, deviceId, code) {
      await assertCurrent();
      const state = await checkRemoteSurfaceAuth({ deviceId, pairDevice: true, includeRemoteSessionToken: false, timeoutMs: 2000 });
      const challengeId = (state.payload?.challenge as { challengeId?: string })?.challengeId;
      if (!challengeId) throw Error('Computer is unavailable. Open Anywhere Access there and retry.');
      const requestNonce = createRemoteBootstrapNonce();
      const outer = await authenticateRemoteDevicePairing({ code,
        binding: { deviceId, authenticatedEmail: account, challengeId, clientInstanceId: body.clientInstanceId,
          clientSigningPublicKey: body.signingPublicKey, clientEncryptionPublicKey: body.encryptionPublicKey,
          ...(candidate.security ? {teamEnrollmentHash:teamEnrollmentHash(candidate)} : {}) },
        request: async pairing => {
          const response = await authenticateRemoteSurface({ deviceId, includeRemoteSessionToken: false,
            body: { ...body, deviceId, challengeId, pairing, ...(candidate.security ? {teamEnrollment:candidate} : {}) }, bootstrapNonce: requestNonce });
          if (!response.ok) throw Error('Computer rejected its code or is offline. Check the local code and retry.');
          return response.payload;
        },
      });
      const payload = await openPublicApiSecurityBootstrapResponse(outer, {
        requestNonce, httpStatus: 200, path: '/remote-access/api/auth', deviceId,
        authenticatedEmail: account, clientEncryptionPublicKey: body.encryptionPublicKey,
        clientSigningPublicKey: body.signingPublicKey,
      }, encryption);
      const fingerprint = await verify(payload, deviceId);
      const certificate = payload?.clientEnrollment as RemoteClientEnrollment | undefined;
      if (!certificate) throw Error('This computer has no trusted team to share enrollment with.');
      await verifyClientEnrollment(certificate, { account, signingPublicKey: body.signingPublicKey,
        encryptionPublicKey: body.encryptionPublicKey, targetDeviceId: deviceId, issuerFingerprint: fingerprint });
      if (candidate.security && (certificate.security?.requireTwoFactor !== candidate.security.requireTwoFactor || certificate.security?.revision !== candidate.security.revision || certificate.teamRequestId !== candidate.requestId))
        throw Error('Computer approved a different security change');
      if (certificate.teamId !== candidate.teamId || certificate.issuerDeviceId !== deviceId ||
        candidate.computers.some(peer => !certificate.computers.some(value => value.deviceId === peer.deviceId && value.publicKey === peer.publicKey)))
        throw Error('Computer approved a different team roster');
      return certificate;
    },
  }).enroll(proposal, codes, progress);
}
