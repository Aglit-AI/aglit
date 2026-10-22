import { createHash } from 'node:crypto';

export type LocalModelSessionGrant = {
  ownerId: string;
  sessionId: string;
  provider: 'codex' | 'grok' | 'muse' | 'antigravity' | 'claude';
  accountId: string;
  model: string;
  expiresAt: number;
};

export type CanonicalModelDispatchInput = {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  workerId: string;
  bodySha256: string;
  localOwnerId?: string;
  localPoolId?: string;
  localGrantId?: string;
  localSessionId?: string;
};

export const buildCanonicalDispatch = (params: CanonicalModelDispatchInput): string =>
  [
    `method=${params.method.toUpperCase()}`,
    `path=${params.path}`,
    `timestamp=${params.timestamp}`,
    `nonce=${params.nonce}`,
    `workerId=${params.workerId}`,
    `bodySha256=${params.bodySha256}`,
    ...(params.localOwnerId !== undefined
      ? [
          `localOwnerId=${JSON.stringify(params.localOwnerId)}`,
          `localPoolId=${JSON.stringify(params.localPoolId)}`,
        ]
      : []),
    ...(params.localGrantId !== undefined
      ? [
          `localGrantId=${JSON.stringify(params.localGrantId)}`,
          `localSessionId=${JSON.stringify(params.localSessionId)}`,
        ]
      : []),
  ].join('\n');

export type LocalModelDispatchSigningInput = {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  workerId: string;
  body: Buffer;
  ownerId: string;
  sessionId: string;
  grantId: string;
};

export const buildLocalModelDispatchSigningInput = (input: LocalModelDispatchSigningInput) => {
  const poolId = `local:${input.ownerId}`;
  const bodySha256 = createHash('sha256').update(input.body).digest('hex');
  return {
    canonical: buildCanonicalDispatch({
      method: input.method,
      path: input.path,
      timestamp: input.timestamp,
      nonce: input.nonce,
      workerId: input.workerId,
      bodySha256,
      localOwnerId: input.ownerId,
      localPoolId: poolId,
      localGrantId: input.grantId,
      localSessionId: input.sessionId,
    }),
    headers: {
      'x-aglit-request-timestamp': input.timestamp,
      'x-aglit-request-nonce': input.nonce,
      'x-aglit-worker-id': input.workerId,
      'x-aglit-signed-path': input.path,
      'x-aglit-body-sha256': bodySha256,
      'x-aglit-signature-version': 'v3',
      'x-aglit-signature-algorithm': 'RSA-SHA256',
      'x-aglit-authenticated-user-id': input.ownerId,
      'x-aglit-model-account-pool-id': poolId,
      'x-aglit-session-id': input.sessionId,
      'x-aglit-local-grant-id': input.grantId,
    },
  };
};
