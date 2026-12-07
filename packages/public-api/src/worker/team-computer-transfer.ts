import type { KVNamespace } from '@cloudflare/workers-types';
import { createHash, createPublicKey, verify } from 'node:crypto';
import type { TeamDirectoryActor } from './account-team-directory';
import type { TransferApproval } from './account-computer-transfers';
import { computerTransferDirectory, teamDefinition } from './team-access-catalog';
import { enrolledComputerIdentity, hasPublishedComputer, type ComputerIdentityEnv } from './computer-identity';
import { isIndividualEmail, requestTeamPolicy, TeamPolicyError, type TeamPolicyView } from './team-access-state';

type Env = ComputerIdentityEnv & { USER_TUNNELS?: KVNamespace };
const teamId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
const computerId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,127}$/.test(value);
const requestId = (value: unknown): value is string => typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const exact = (body: object, keys: string) => Object.keys(body).sort().join(',') === keys;

function signedComputerFingerprint(actor: TeamDirectoryActor, input: {
  requestId: string; deviceId: string; sourceTeamId: string; targetTeamId: string; publicKey: unknown; signature: unknown;
}): string {
  try {
    if (typeof input.publicKey !== 'string' || typeof input.signature !== 'string' || input.publicKey.length > 8192 ||
        input.signature.length > 2048) throw Error('Invalid key or signature');
    const key = createPublicKey({ key: Buffer.from(input.publicKey, 'base64'), type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw Error('RSA key required');
    const challenge = JSON.stringify(['aglit-computer-transfer:v1', input.requestId, input.deviceId,
      input.sourceTeamId, input.targetTeamId, actor.userId]);
    if (!verify('RSA-SHA256', Buffer.from(challenge), key, Buffer.from(input.signature, 'base64'))) throw Error('Invalid signature');
    return createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  } catch {
    throw new TeamPolicyError('The original computer must sign the transfer request', 403);
  }
}

export async function transferTeamComputer(env: Env, actor: TeamDirectoryActor, body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TeamPolicyError('Invalid computer transfer', 400);
  const input = body as Record<string, unknown>;
  // Pending requests are listed only to the source team owner, on that team's own view.
  if (input.action === 'list' && exact(input, 'action,teamId') && teamId(input.teamId)) {
    const source = await teamDefinition(env, input.teamId);
    if (source?.ownerUserId !== actor.userId) return { transfers: [] };
    const result = await computerTransferDirectory(env, { action: 'list_pending_transfers', actor, teamId: input.teamId });
    return { transfers: 'transfers' in result ? result.transfers : [] };
  }
  if (!requestId(input.requestId) || !computerId(input.deviceId)) throw new TeamPolicyError('Invalid transfer or computer ID', 400);
  const base = { requestId: input.requestId, deviceId: input.deviceId };
  if (input.action === 'decline' && exact(input, 'action,deviceId,requestId')) {
    const result = await computerTransferDirectory(env, { action: 'decline_transfer', actor, input: base });
    if ('declined' in result && result.declined) return { ...base, status: 'declined' as const };
    throw new TeamPolicyError('Only the source team owner can decline this pending transfer', 403);
  }
  if (!env.SCOPED_REMOTE_DEVICES || !env.USER_TUNNELS) throw Error('Computer registration unavailable');

  if (input.action === 'request' && exact(input, 'action,deviceId,publicKey,requestId,signature,sourceTeamId,targetTeamId') &&
      teamId(input.sourceTeamId) && teamId(input.targetTeamId) && input.sourceTeamId !== input.targetTeamId) {
    const target = await teamDefinition(env, input.targetTeamId);
    if (target?.ownerUserId !== actor.userId ||
        !(await requestTeamPolicy<TeamPolicyView>(env, target, { action: 'view', email: actor.email })).canManage)
      throw new TeamPolicyError('The destination team owner must request the transfer', 403);
    const fingerprint = signedComputerFingerprint(actor, {
      ...base, sourceTeamId: input.sourceTeamId, targetTeamId: input.targetTeamId,
      publicKey: input.publicKey, signature: input.signature,
    });
    if (await hasPublishedComputer(env, base.deviceId)) {
      const [identity, source] = await Promise.all([
        enrolledComputerIdentity(env, base.deviceId, { requireEnabled: true }), teamDefinition(env, input.sourceTeamId),
      ]);
      if (!identity || ![source?.ownerUserId, actor.userId].includes(identity.ownerUserId) || fingerprint !== identity.publicKeyFingerprint)
        throw new TeamPolicyError('Use the computer enrolled to the source team to request the transfer', 403);
    }
    const result = await computerTransferDirectory(env, { action: 'request_transfer', actor, input: {
      ...base, sourceTeamId: input.sourceTeamId, targetTeamId: input.targetTeamId, fingerprint,
    } });
    if ('receipt' in result && result.receipt) return result.receipt;
    throw new TeamPolicyError('The source computer or destination team has changed', 409);
  }

  if (input.action === 'approve' && exact(input, 'action,deviceId,fingerprint,leaveSourceWithoutManager,recipientEmail,requestId') &&
      typeof input.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(input.fingerprint) && typeof input.recipientEmail === 'string' && typeof input.leaveSourceWithoutManager === 'boolean') {
    const recipientEmail = input.recipientEmail.trim().toLowerCase();
    if (!isIndividualEmail(recipientEmail)) throw new TeamPolicyError('A valid destination owner email is required', 400);
    const approval: TransferApproval = { ...base, recipientEmail, fingerprint: input.fingerprint,
      leaveSourceWithoutManager: input.leaveSourceWithoutManager };
    const inspected = await computerTransferDirectory(env, { action: 'inspect_transfer', actor, input: approval });
    const current = 'transfer' in inspected ? inspected.transfer : null;
    if (!current) throw new TeamPolicyError('The source owner must approve the matching request and recipient', 403);
    if (current.status === 'approved') {
      const result = await computerTransferDirectory(env, { action: 'approve_transfer', actor, input: approval });
      if ('receipt' in result && result.receipt) return result.receipt;
      throw new TeamPolicyError('The transfer approval has expired', 409);
    }
    const source = await teamDefinition(env, current.sourceTeamId);
    if (source?.ownerUserId !== actor.userId ||
        !(await requestTeamPolicy<TeamPolicyView>(env, source, { action: 'view', email: actor.email })).canManage)
      throw new TeamPolicyError('The source team owner must approve the transfer', 403);
    const [published, old] = await Promise.all([
      hasPublishedComputer(env, base.deviceId),
      env.USER_TUNNELS.get<{ devices?: Array<{ deviceId: string }> }>(actor.userId, { type: 'json', cacheTtlBypass: true } as any),
    ]);
    const existing = published ? await enrolledComputerIdentity(env, base.deviceId, { requireEnabled: true }) : undefined;
    if ((published && (existing?.ownerUserId !== current.targetOwnerId || existing.publicKeyFingerprint !== current.fingerprint)) ||
        old?.devices?.some(device => device.deviceId === base.deviceId))
      throw new TeamPolicyError('Sign the source owner out on this computer and wait for its old access to be revoked', 409);
    const result = await computerTransferDirectory(env, { action: 'approve_transfer', actor, input: approval });
    if ('receipt' in result && result.receipt) return result.receipt;
    throw new TeamPolicyError('The source or destination team changed, or removing its manager requires explicit consent', 409);
  }
  throw new TeamPolicyError('Invalid computer transfer', 400);
}
