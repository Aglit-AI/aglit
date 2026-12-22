import { sha256 } from '@noble/hashes/sha256';
import {
  buildRemoteRequestProof,
  requestProofExpiry,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';

/** The native signer is restricted to this session's v2 requests, never arbitrary strings. */
export function assertMobileRequestProof(
  data: string,
  nonce: string,
  sessionToken: string,
  deviceId: string,
  bodyJson: string,
  /** SHA-256 of this exact bodyJson, when the caller already had the system compute it. */
  bodySha256?: string
): void {
  const proof: unknown = JSON.parse(data);
  if (
    !Array.isArray(proof) ||
    proof.length !== 7 ||
    proof.some((value) => typeof value !== 'string') ||
    proof[0] !== 'aglit-remote-request-v2' ||
    !['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(proof[1]) ||
    !proof[2].startsWith('/') ||
    proof[2].startsWith('//') ||
    proof[5] !== nonce
  ) {
    throw new Error('native_request_proof_required');
  }
  const routeDeviceId = new URL(proof[2], 'https://remote-request.invalid').searchParams.get(
    'deviceId'
  );
  if (routeDeviceId && routeDeviceId !== deviceId) throw new Error('native_crypto_scope_mismatch');
  requestProofExpiry(proof[4]);
  const bodyDigest = bodySha256 ?? Array.from(sha256(JSON.stringify(JSON.parse(bodyJson) ?? {})), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  if (bodyDigest !== proof[6]) throw new Error('native_request_body_mismatch');
  const tokenDigest = Array.from(sha256(sessionToken), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  const expected = buildRemoteRequestProof(
    { version: '2', method: proof[1], path: proof[2], timestamp: proof[4], sessionToken },
    nonce,
    proof[6],
    tokenDigest
  );
  if (expected !== data) throw new Error('native_request_proof_scope_mismatch');
}
