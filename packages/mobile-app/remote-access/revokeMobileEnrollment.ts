import * as ExpoCrypto from 'expo-crypto';
import {
  generateNonce,
  prepareEncryptedRemoteSessionRequest,
  readRemoteSessionJsonResponse,
  signRaw,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import type { RemoteSessionRecord } from './deviceSessionSelection';

type CredentialInput = Parameters<typeof prepareEncryptedRemoteSessionRequest>[1];

export async function revokeMobileEnrollment(input: {
  account: string;
  deviceId: string;
  runtimeOrigin: string;
  session: RemoteSessionRecord;
  signing: CredentialInput['signing'];
  encryption: CredentialInput['encryption'];
  bearerToken?: string | null;
  headers: Record<string, string>;
}): Promise<boolean> {
  const { session, account } = input;
  if (!session.sessionToken || !session.serverPublicKey || session.verifiedAccountId !== account ||
      !/^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? '')) {
    throw new Error('Verified mobile device session required for sign-out.');
  }
  const url = new URL('/remote-access/api/auth/session', input.runtimeOrigin);
  url.searchParams.set('deviceId', input.deviceId);
  const method = 'DELETE';
  const request = prepareEncryptedRemoteSessionRequest({}, {
    requestContext: { method, path: url.href },
    signing: input.signing,
    encryption: { ...input.encryption, serverPublicKeyBase64: session.serverPublicKey },
    remoteSessionToken: session.sessionToken,
    bearerToken: input.bearerToken,
    headers: input.headers,
    randomBytes: ExpoCrypto.getRandomBytes,
    generateNonce,
    signRequest: ({ privateKeyBase64, dataToSign, algorithm }) =>
      signRaw(privateKeyBase64, dataToSign, algorithm),
    getCachedAesKey: () => null,
  });
  const response = await fetch(url.href, {
    method,
    headers: { 'Content-Type': 'application/json', ...request.headers },
    body: JSON.stringify(request.jsonBody),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Mobile team enrollment revocation was not confirmed.');
  const receipt = await readRemoteSessionJsonResponse<{ revoked?: boolean; teamDeliveryPending?: boolean }>(
    response, request.decryptResponse
  );
  if (receipt.revoked !== true || typeof receipt.teamDeliveryPending !== 'boolean') {
    throw new Error('Invalid team enrollment revocation acknowledgement.');
  }
  return receipt.teamDeliveryPending;
}
