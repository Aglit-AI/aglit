// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// Squads: who shares a chat started in a team, proven by the Worker's signature and checked live.
import { createHash, createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import type { Context } from 'hono';
import { enrolledComputerIdentity, type ComputerIdentity, type ComputerIdentityEnv } from '../../../../../packages/public-api/src/worker/computer-identity';
import { getAuthorizedRemoteContext, hasAuthorizedRemoteContext } from '../../../../../packages/public-api/src/worker/remote-access/authorized-context';
import { authorizedDevicesInTeam } from '../../../../../packages/public-api/src/worker/remote-access/team-device-access';
import { teamDefinition, teamsForDevice } from '../../../../../packages/public-api/src/worker/team-access-catalog';
import { teamEnrollmentOwner } from '../../../../../packages/public-api/src/worker/team-access-catalog-shared';
import type { TeamAccessDurableObject } from '../../../../../packages/public-api/src/worker/team-access-durable-object';
import {
  hasAcceptedTeamAccess, isIndividualEmail as singleEmail, normalizedEmail, requestTeamPolicy, type TeamAccessEnv, type TeamPolicy,
} from '../../../../../packages/public-api/src/worker/team-access-state';
import { verifyThirdPartyDeviceRequest } from '../../../../../packages/public-api/src/worker/third-party-api/device-signature-auth';
import { verifySquadCreationProof, type SignedSquadCreationScope } from './creation-proof';

type Env = TeamAccessEnv & ComputerIdentityEnv;

export async function resolveSquadCreationScope(context: Context, env: Env, selectedTeamId?: string) {
  if (context.req.method !== 'POST' || !hasAuthorizedRemoteContext(context)) return;
  const { principal, selectedDevice, allowedDeviceIds } = getAuthorizedRemoteContext(context);
  if (principal.kind !== 'human' || principal.sessionComputerId || principal.mechanism === 'impersonation' ||
      !principal.csrfValidated ||
      !selectedDevice || !allowedDeviceIds.includes(selectedDevice.deviceId)) return;

  const deviceId = selectedDevice.deviceId;
  // Never infer a team from an account default or a device with ambiguous ownership.
  const candidates = selectedTeamId ? [await teamDefinition(env, selectedTeamId)] : await teamsForDevice(env, deviceId);
  const team = candidates.length === 1 ? candidates[0] : undefined;
  if (!team?.companyId || (selectedTeamId && team.teamId !== selectedTeamId)) return;
  const ownerEmail = principal.actor.email.trim().toLowerCase();
  const ownerUserId = principal.actor.id;
  if (!ownerEmail || !ownerUserId || !(await authorizedDevicesInTeam(env, team, [deviceId], ownerEmail)).has(deviceId)) return;

  if (!selectedTeamId) {
    const { squads } = await requestTeamPolicy<{ squads: { memberEmails: string[] }[] }>(
      env, team, { action: 'list_squads', email: ownerEmail }
    );
    if (!squads.some(squad => squad.memberEmails.includes(ownerEmail))) return;
  }
  return { companyId: team.companyId, teamId: team.teamId, deviceId, ownerUserId, ownerEmail };
}

function resolveSquadParticipantEmails(
  policy: TeamPolicy,
  resource: { teamId: string; companyId?: string; ownerEmail: string } | undefined,
  includeStarter = false,
): string[] {
  if (!resource?.teamId || policy.retiredBy || resource.teamId !== policy.teamId ||
      resource.companyId !== policy.companyId) return [];

  const ownerEmail = normalizedEmail(resource.ownerEmail);
  const accepted = new Set(policy.members.filter(hasAcceptedTeamAccess).map(member => member.email));
  if (!singleEmail(ownerEmail) || !accepted.has(ownerEmail)) return [];

  // Only delivery authorization needs the verified starter. The participant
  // endpoint continues to return squadmates only.
  const participants = new Set<string>();
  if (includeStarter) participants.add(ownerEmail);
  for (const squad of policy.squads ?? []) {
    if (!squad.memberEmails.includes(ownerEmail)) continue;
    for (const email of squad.memberEmails) {
      if (email !== ownerEmail && accepted.has(email)) participants.add(email);
    }
  }
  return [...participants].sort();
}

async function readCurrentSquadParticipantEmails(
  env: ComputerIdentityEnv,
  target: Readonly<{ deviceId: string; sessionId: string; verifiedSignerFingerprint: string; includeStarter?: boolean }>,
  scope: SignedSquadCreationScope | undefined,
  trustedWorkerKey: KeyObject,
): Promise<string[]> {
  const namespace = env.TEAM_ACCESS_STATE;
  if (!namespace || !target.verifiedSignerFingerprint || !scope?.teamId || !scope.companyId || !scope.sessionId || !scope.deviceId ||
      scope.sessionId !== target.sessionId || scope.deviceId !== target.deviceId ||
      !verifySquadCreationProof(scope, trustedWorkerKey)) return [];
  const team = await teamDefinition(env, scope.teamId);
  if (!team || team.companyId !== scope.companyId ||
      team.teamId !== scope.teamId || !team.deviceIds.includes(target.deviceId)) return [];
  const signer = await enrolledComputerIdentity(env, target.deviceId, { requireEnabled: true });
  if (!signer || signer.ownerUserId !== teamEnrollmentOwner(team, target.deviceId) ||
      signer.publicKeyFingerprint !== target.verifiedSignerFingerprint) return [];
  const stub = namespace.get(namespace.idFromName(`team-access:v1:${team.companyId}:${team.teamId}`)) as unknown as
    Pick<TeamAccessDurableObject, 'existingPolicy'>;
  const policy = await stub.existingPolicy() as TeamPolicy | undefined;
  return policy ? resolveSquadParticipantEmails(policy, scope, target.includeStarter) : [];
}


const lookupPath = /^\/remote-access\/api\/chats\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\/squad-participants$/;
const maxBodyBytes = 4096;

const response = (body: object, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

async function readScopeBytes(request: Request): Promise<Uint8Array | undefined> {
  if (!request.body || Number(request.headers.get('content-length')) > maxBodyBytes) return;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBodyBytes);
  let offset = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return bytes.subarray(0, offset);
      if (offset + chunk.value.byteLength > bytes.byteLength) {
        await reader.cancel();
        return;
      }
      bytes.set(chunk.value, offset);
      offset += chunk.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

function squadWorkerPublicKey(material?: string): KeyObject {
  const key = material?.trim();
  if (!key) throw new Error('Missing worker identity');
  const privateKey = createPrivateKey(key.includes('BEGIN PRIVATE KEY') ? key : {
    key: Buffer.from(key, 'base64'), format: 'der', type: 'pkcs8',
  });
  return createPublicKey(privateKey);
}

function parseScope(bytes: Uint8Array, sessionId: string, deviceId: string): SignedSquadCreationScope | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const { companyId, teamId, ownerUserId, ownerEmail, proof } = value as Record<string, unknown>;
    if (typeof companyId !== 'string' || !companyId || typeof teamId !== 'string' || !teamId ||
        typeof ownerUserId !== 'string' || !ownerUserId || typeof ownerEmail !== 'string' || !ownerEmail ||
        typeof proof !== 'string' || !/^[A-Za-z0-9_-]{342,1024}$/.test(proof) ||
        !('sessionId' in value) || value.sessionId !== sessionId || !('deviceId' in value) || value.deviceId !== deviceId) return;
    return { companyId, teamId, ownerUserId, ownerEmail, proof, sessionId, deviceId };
  } catch {
    return;
  }
}

async function handleSignedSquadRosterRequest(
  request: Request,
  env: ComputerIdentityEnv,
  trustedWorkerKey: KeyObject,
): Promise<Response> {
  const url = new URL(request.url);
  const match = lookupPath.exec(url.pathname);
  if (!match || request.method !== 'POST' || url.search || request.headers.has('content-encoding')) {
    return response({ error: 'invalid_squad_roster_request' }, 400);
  }
  if (!request.headers.has('x-aglit-request-signature')) return response({ error: 'device_signature_required' }, 401);
  try {
    const bytes = await readScopeBytes(request);
    if (!bytes) return response({ error: 'invalid_squad_roster_body' }, 400);
    const signer = await verifyThirdPartyDeviceRequest({
      request, env, expectedPath: url.pathname, bodySha256: createHash('sha256').update(bytes).digest('hex'),
    });
    if (!signer.ok || !signer.publicKeyFingerprint) return response({ error: 'device_signature_required' }, 401);
    const sessionId = match[1];
    const scope = parseScope(bytes, sessionId, signer.deviceId);
    if (!scope) return response({ error: 'invalid_squad_roster_scope' }, 403);
    const participantEmails = await readCurrentSquadParticipantEmails(env, {
      deviceId: signer.deviceId, sessionId, verifiedSignerFingerprint: signer.publicKeyFingerprint,
    }, scope, trustedWorkerKey);
    return response({ participantEmails });
  } catch {
    return response({ error: 'squad_roster_unavailable' }, 503);
  }
}

/** The signed computer that started a squad chat asks who is in it. */
export async function rosterRequest(request: Request, env: ComputerIdentityEnv & { AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string }) {
  return handleSignedSquadRosterRequest(request, env, squadWorkerPublicKey(env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY));
}

// A personal computer may have no assigned employee. Only the original signed
// computer, for this exact worker-created chat, may address its current squad.
// Check again on send, even if discovery succeeded a moment ago.
export async function permitsSquadDelivery(
  c: Context, source: ComputerIdentity | null, sessionId: unknown, emails: readonly string[]
): Promise<boolean> {
  const header = c.req.header('x-aglit-squad-proof');
  if (!source || typeof sessionId !== 'string' || !sessionId || !header ||
      header.length > 5462 || !/^[A-Za-z0-9_-]+$/.test(header) || !emails.length) return false;
  try {
    const scope = parseScope(Buffer.from(header, 'base64url'), sessionId, source.deviceId);
    if (!scope) return false;
    const roster = await readCurrentSquadParticipantEmails(c.env, {
      deviceId: source.deviceId, sessionId, verifiedSignerFingerprint: source.publicKeyFingerprint,
      includeStarter: true,
    }, scope, squadWorkerPublicKey(c.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY));
    return emails.every(email => roster.includes(email));
  } catch {
    return false;
  }
}

