// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { verify, type KeyObject } from 'node:crypto';

type SquadCreationClaims = Readonly<{
  companyId: string;
  teamId: string;
  deviceId: string;
  ownerUserId: string;
  ownerEmail: string;
  sessionId: string;
}>;

export type SignedSquadCreationScope = SquadCreationClaims & Readonly<{ proof: string }>;

export function squadCreationProofPayload(scope: SquadCreationClaims) {
  return new TextEncoder().encode(JSON.stringify([
    'aglit.squad-creation.v1', scope.companyId, scope.teamId, scope.deviceId,
    scope.ownerUserId, scope.ownerEmail, scope.sessionId,
  ]));
}

export function verifySquadCreationProof(
  scope: SignedSquadCreationScope,
  publicKey: KeyObject,
): boolean {
  if (!/^[A-Za-z0-9_-]{342,1024}$/.test(scope.proof) || publicKey.asymmetricKeyType !== 'rsa') return false;
  const signature = Buffer.from(scope.proof, 'base64url');
  return signature.toString('base64url') === scope.proof && verify('RSA-SHA256', squadCreationProofPayload(scope), publicKey, signature);
}
