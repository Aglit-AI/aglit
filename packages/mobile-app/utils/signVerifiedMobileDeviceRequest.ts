import { signRaw } from '@aglit-ai/public-api-client/mobile-remote-session-client';
import type { RemoteSessionRecord } from '../remote-access/deviceSessionSelection';
import { assertMobileRequestProof } from './mobileRequestProof';

/** A trusted document can request signatures, never the native private key. */
export function signVerifiedMobileDeviceRequest(input: {
  accountId: string; deviceId: string; session?: RemoteSessionRecord;
  signing: { privateKeyBase64: string; algorithm?: 'Ed25519' | 'RSA-SHA256' };
  dataToSign: string; nonce: string; bodyJson: string;
}, sign = signRaw): string {
  const { session, accountId, deviceId, signing, dataToSign, nonce, bodyJson } = input;
  if (!dataToSign || !nonce || !session?.sessionToken ||
      session.verifiedAccountId !== accountId ||
      !/^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? ''))
    throw new Error('native_request_proof_required');
  assertMobileRequestProof(dataToSign, nonce, session.sessionToken, deviceId, bodyJson);
  return sign(signing.privateKeyBase64, dataToSign, signing.algorithm ?? 'Ed25519');
}
