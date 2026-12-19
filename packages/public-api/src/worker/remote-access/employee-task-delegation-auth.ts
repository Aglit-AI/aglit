import type { R2Bucket } from '@cloudflare/workers-types';
import { createHash } from 'node:crypto';
import { parseManagedDeviceEnvelope } from '@aglit-ai/crypto/sealed-managed-device';
import { enrolledTeamForDevice, type EnrolledTeamEnv } from '../enrolled-team';
import { verifyThirdPartyDeviceRequest } from '../third-party-api/device-signature-auth';
import { enrolledComputerIdentities } from '../computer-identity';
import { currentSharedDeviceTeam } from './team-device-access';
import { globalRemoteDeviceKey } from '../global-device-registration-key';
import { teamEnrollmentOwner } from '../team-access-catalog-shared';
import type { DeviceRegistration } from '../remote-access-device-types';
import { requestTeamPolicy, TeamPolicyError, type TeamInviteLinkPolicy } from '../team-access-state';

const MAX_MEMBERSHIP_KEYS = 50;
const TASK_ROUTE = /^\/remote-access\/api\/agents\/([^/]+)\/tools\/execute$/;
const PIPELINE_ROUTE = /^\/remote-access\/api\/pipelines\/native\/(?:authorizations|admissions|cancellations|receipts|logs|cli-acceptance|receipt-ready)$/;
const FILE_ROUTE = /^\/remote-access\/api\/session-assets\/([^/]+)\/([^/]+)\/e2ee\/([0-9a-f-]{36})$/;
const TEAM_ENROLLMENT_ROUTE = /^\/remote-access\/api\/teams\/([A-Za-z0-9._:-]{1,128})\/enrollment-broadcast$/;
export type AuthenticatedEmployeeRequest = {
  kind: 'task' | 'file' | 'pipeline' | 'enrollment';
  targetDeviceId: string;
  rawBody: string;
  byteCount?: number;
};

async function authenticateOwnerPipelineRequest(request: Request, env: EnrolledTeamEnv,
  envelope: ReturnType<typeof parseManagedDeviceEnvelope>, rawBody: string): Promise<AuthenticatedEmployeeRequest | Response> {
  const deny = (status: number, error: string) => Response.json({ error }, { status });
  const [source, target] = await enrolledComputerIdentities(
    env, [envelope.sourceDeviceId, envelope.targetDeviceId], { requireEnabled: true }
  );
  if (!source || !target || typeof source.ownerUserId !== 'string' || !source.ownerUserId.trim() ||
      source.ownerUserId !== target.ownerUserId) return deny(403, 'Pipeline owner endpoints unavailable');
  const signed = await verifyThirdPartyDeviceRequest({ request,
    bodySha256: createHash('sha256').update(rawBody).digest('hex'), expectedPath: envelope.path,
    expectedSignatureVersion: 'v1', trustedPublicKeys: new Map([[source.deviceId, source.publicKey]]), env: {},
  });
  if (!signed.ok) return deny(signed.status, signed.code);
  if (signed.deviceId !== source.deviceId) return deny(403, 'Pipeline signing source mismatch');
  if (!await currentSharedDeviceTeam(env, source, target))
    return deny(403, 'Pipeline endpoints are not in the same team');
  // The relay cannot open the envelope. The destination authorizes the native
  // grant and deduplicates admission and cancellation against the original
  // attempt. Receipt hints coalesce there, and responses are sealed to the caller.
  return { kind: 'pipeline', targetDeviceId: target.deviceId, rawBody };
}

/** The relay authorizes enrolled endpoints using signed opaque envelopes.
 * Only the destination can parse or authorize application task/file/native-pipeline contents.
 * An enrolled transport key is never a native pipeline execution grant.
 */
export async function authenticateEmployeeRequest(
  request: Request,
  env: EnrolledTeamEnv & { AGLIT_ARTIFACTS?: R2Bucket }
): Promise<AuthenticatedEmployeeRequest | Response | null> {
  const url = new URL(request.url);
  // `membership` lists current computers; `removed-members` lists people whose access was
  // removed, so each team computer revokes their client keys (also after being offline).
  const membership = /^\/remote-access\/api\/teams\/([A-Za-z0-9._:-]{1,128})\/(membership|removed-members|invite-link|autopilot)$/.exec(url.pathname);
  if (membership) {
    const deny = () => Response.json({ error: 'team_membership_denied' }, { status: 403 });
    const applyChange = (membership[2] === 'invite-link' || membership[2] === 'autopilot') && request.method === 'POST';
    if ((!applyChange && request.method !== 'GET') || url.search || request.headers.has('content-encoding')) return deny();
    if (applyChange && Number(request.headers.get('content-length')) > 128) return deny();
    try {
      const source = request.headers.get('x-aglit-device-id') ?? '';
      // Only the membership response lists other computers. Revocation polls
      // and team settings need the current signer's enrollment and team policy.
      const enrolled = await enrolledTeamForDevice(env, source, membership[2] === 'membership'
        ? undefined : { targetDeviceId: source, maxKeys: MAX_MEMBERSHIP_KEYS });
      if (!enrolled || enrolled.team.teamId !== membership[1] || enrolled.keys.size > MAX_MEMBERSHIP_KEYS) return deny();
      const rawBody = applyChange ? await request.text() : '';
      if (rawBody.length > 128) return deny();
      const signed = await verifyThirdPartyDeviceRequest({ request, expectedPath: url.pathname,
        bodySha256: createHash('sha256').update(rawBody).digest('hex'), trustedPublicKeys: enrolled.keys, env: {} });
      if (!signed.ok || signed.deviceId !== source) return deny();
      if (membership[2] === 'invite-link' || membership[2] === 'autopilot') {
        let input: { requestId?: unknown } | null = null;
        if (applyChange) {
          try { input = JSON.parse(rawBody); } catch { /* Invalid request below. */ }
          if (!input || Object.keys(input).join(',') !== 'requestId' || typeof input.requestId !== 'string' ||
              !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(input.requestId))
            return Response.json({ error: 'Invalid team settings request' }, { status: 400 });
        }
        if (membership[2] === 'autopilot') {
          // Personal Team registration records the employee on the computer,
          // not necessarily on the roster. Bind the fallback to the same signed
          // enrollment. Never infer an employee from a name or request argument.
          let employeeId = enrolled.employeeId(source);
          if (!employeeId) {
            const device = await env.SCOPED_REMOTE_DEVICES?.get<DeviceRegistration & { ownerUserId: string }>(
              globalRemoteDeviceKey(source), { type: 'json', cacheTtlBypass: true } as any);
            if (!device || device.enabled !== true || device.deviceId !== source ||
                !device.ownerUserId || device.ownerUserId !== teamEnrollmentOwner(enrolled.team, source) ||
                !device.publicKey || device.publicKey !== enrolled.keys.get(source) ||
                typeof device.employeeId !== 'string' || !device.employeeId.trim() || device.employeeId.length > 128)
              return deny();
            employeeId = device.employeeId.trim();
          }
          const policy = await requestTeamPolicy<{ enabled: boolean }>(env, enrolled.team, {
            action: applyChange ? 'apply_autopilot' : 'read_autopilot', email: enrolled.ownerEmail,
            ...(input ? { requestId: input.requestId as string } : {}),
          });
          return Response.json({ teamId: enrolled.team.teamId, deviceId: source, employeeId, enabled: policy.enabled },
            { headers: { 'Cache-Control': 'private, no-store' } });
        }
        const policy = await requestTeamPolicy<TeamInviteLinkPolicy>(env, enrolled.team, {
          action: applyChange ? 'apply_invite_link' : 'device_invite_link', email: enrolled.ownerEmail,
          ...(input ? { requestId: input.requestId as string } : {}),
        });
        return Response.json(policy, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (membership[2] === 'removed-members') {
        const result = await requestTeamPolicy<{ removedMembers: Array<{ email: string; revokedAt: string | null }> }>(
          env, enrolled.team, { action: 'removed_members', email: enrolled.ownerEmail });
        return Response.json({ removedMembers: result.removedMembers }, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      return Response.json({ deviceIds: [...enrolled.keys.keys()] }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
      if ((membership[2] === 'invite-link' || membership[2] === 'autopilot') && error instanceof TeamPolicyError)
        return Response.json({ error: error.message }, { status: error.status });
      return Response.json({ error: 'team_membership_unavailable' }, { status: 503 });
    }
  }
  const file = request.method === 'PUT';
  const pipeline = PIPELINE_ROUTE.test(url.pathname);
  const enrollment = TEAM_ENROLLMENT_ROUTE.exec(url.pathname);
  const route = file ? FILE_ROUTE.exec(url.pathname) : TASK_ROUTE.exec(url.pathname) ?? enrollment ?? (pipeline ? PIPELINE_ROUTE.exec(url.pathname) : null);
  const employeeHeaders = request.headers.has('x-aglit-device-id') || request.headers.has('x-aglit-employee-file-manifest');
  if (!employeeHeaders) return null;
  // Legacy plaintext file routes cannot fall through into ordinary viewer dispatch.
  const isEmployeeRoute = /^\/remote-access\/api\/(?:agents\/[^/]+\/tools\/execute|session-assets\/)/.test(url.pathname);
  if (!isEmployeeRoute && !pipeline && !enrollment) return null;
  const deny = (status: number, error: string) => Response.json({ error }, { status });
  if (!route || (!file && request.method !== 'POST')) return deny(400, 'Encrypted employee transport required');
  try {
    if (url.search || request.headers.has('content-encoding')) return deny(400, 'Invalid employee transport scope');
    let rawBody: string, byteCount: number | undefined;
    if (file) {
      const header = request.headers.get('x-aglit-employee-file-manifest') ?? '';
      if (!/^[A-Za-z0-9_-]+$/.test(header) || header.length > 32768) return deny(400, 'Invalid encrypted file manifest');
      rawBody = Buffer.from(header, 'base64url').toString('utf8');
      if (Buffer.from(rawBody).toString('base64url') !== header) return deny(400, 'Invalid encrypted file encoding');
      const length = request.headers.get('content-length') ?? '';
      if (!/^[1-9][0-9]*$/.test(length) || Number(length) < 20 || Number(length) > 1074069524 || request.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') return deny(400, 'Invalid encrypted file length');
      byteCount = Number(length);
    } else {
      const limit = pipeline ? 65536 : enrollment ? 1500000 : 24 * 1024 * 1024;
      if (Number(request.headers.get('content-length')) > limit) return deny(413, 'Encrypted request too large');
      rawBody = await request.clone().text();
      if (rawBody.length > limit) return deny(413, 'Encrypted request too large');
    }
    let envelope;
    try { envelope = parseManagedDeviceEnvelope(JSON.parse(rawBody)); }
    catch { return deny(400, 'Encrypted employee envelope required'); }
    if (envelope.method !== request.method || envelope.path !== url.pathname ||
      (enrollment ? envelope.employeeId !== `team:${enrollment[1]}:${envelope.targetDeviceId}` :
        !pipeline && envelope.employeeId !== decodeURIComponent(route[1]))) return deny(403, 'Employee routing scope mismatch');
    if (pipeline && envelope.employeeId === `pipeline-device:${envelope.targetDeviceId}`)
      return await authenticateOwnerPipelineRequest(request, env, envelope, rawBody);
    if (url.pathname === '/remote-access/api/pipelines/native/receipt-ready') return deny(403, 'Pipeline owner endpoints required');
    // Each envelope addresses exactly one peer. Both endpoints must be authorized.
    const enrolled = await enrolledTeamForDevice(env, envelope.sourceDeviceId,
      { targetDeviceId: envelope.targetDeviceId });
    if (!enrolled) return deny(403, 'Employee team assignment unavailable');
    if (enrollment && enrolled.team.teamId !== enrollment[1]) return deny(403, 'Enrollment team scope mismatch');
    const trustedPublicKeys = enrolled.keys;
    const signed = await verifyThirdPartyDeviceRequest({
      request, bodySha256: createHash('sha256').update(rawBody).digest('hex'),
      expectedPath: url.pathname, expectedSignatureVersion: file ? 'asset-v1' : 'v1', trustedPublicKeys, env: {},
    });
    if (!signed.ok) return deny(signed.status, signed.code);
    if (signed.deviceId !== envelope.sourceDeviceId) return deny(403, 'Employee signing source mismatch');
    if ((!enrollment && enrolled.employeeId(envelope.targetDeviceId) !== envelope.employeeId) || !trustedPublicKeys.has(envelope.targetDeviceId)) return deny(403, 'Employee destination is not enrolled');
    if (!env.AGLIT_ARTIFACTS) return deny(503, 'Employee replay protection unavailable');
    const nonceKey = createHash('sha256').update(JSON.stringify([signed.deviceId, request.headers.get('x-aglit-request-nonce')])).digest('hex');
    const claimed = await env.AGLIT_ARTIFACTS.put(`employee-delegation/nonces/${nonceKey}`, '1', { onlyIf: { etagDoesNotMatch: '*' } });
    if (!claimed) return deny(409, 'Employee request nonce consumed');
    return { kind: file ? 'file' : pipeline ? 'pipeline' : enrollment ? 'enrollment' : 'task', targetDeviceId: envelope.targetDeviceId, rawBody, ...(file ? { byteCount } : {}) };
  } catch { return deny(503, 'Employee delegation authorization unavailable'); }
}
