import type { R2Bucket } from '@cloudflare/workers-types';
import { createHash } from 'node:crypto';
import { parseManagedDeviceEnvelope } from '@aglit-ai/crypto/sealed-managed-device';
import { employeeTeamPublicKeys, selectEmployeeTeamAssignments } from '@aglit-ai/types/employee-task-delegation';
import workspaces from '../../../../pipeline-app/data/generated-enterprise-workspaces.json';
import { verifyThirdPartyDeviceRequest } from '../third-party-api/device-signature-auth';

const TASK_ROUTE = /^\/remote-access\/api\/agents\/([^/]+)\/tools\/execute$/;
const PIPELINE_ROUTE = /^\/remote-access\/api\/pipelines\/native\/(?:admissions|receipts|logs)$/;
const FILE_ROUTE = /^\/remote-access\/api\/session-assets\/([^/]+)\/([^/]+)\/e2ee\/([0-9a-f-]{36})$/;
export type AuthenticatedEmployeeRequest = {
  kind: 'task' | 'file' | 'pipeline';
  targetDeviceId: string;
  rawBody: string;
  byteCount?: number;
};

/** The relay authorizes enrolled endpoints using signed opaque envelopes.
 * Only the destination can parse or authorize application task/file/native-pipeline contents.
 * An enrolled transport key is never a native pipeline execution grant.
 */
export async function authenticateEmployeeRequest(
  request: Request,
  env: { AGLIT_ARTIFACTS?: R2Bucket }
): Promise<AuthenticatedEmployeeRequest | Response | null> {
  const url = new URL(request.url);
  const file = request.method === 'PUT';
  const pipeline = PIPELINE_ROUTE.test(url.pathname);
  const route = file ? FILE_ROUTE.exec(url.pathname) : TASK_ROUTE.exec(url.pathname) ?? (pipeline ? PIPELINE_ROUTE.exec(url.pathname) : null);
  const employeeHeaders = request.headers.has('x-aglit-device-id') || request.headers.has('x-aglit-employee-file-manifest');
  if (!employeeHeaders) return null;
  // Legacy plaintext file routes cannot fall through into ordinary viewer dispatch.
  const isEmployeeRoute = /^\/remote-access\/api\/(?:agents\/[^/]+\/tools\/execute|session-assets\/)/.test(url.pathname);
  if (!isEmployeeRoute && !pipeline) return null;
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
      if (Number(request.headers.get('content-length')) > (pipeline ? 65536 : 24 * 1024 * 1024)) return deny(413, 'Encrypted request too large');
      rawBody = await request.clone().text();
      if (rawBody.length > (pipeline ? 65536 : 24 * 1024 * 1024)) return deny(413, 'Encrypted request too large');
    }
    let envelope;
    try { envelope = parseManagedDeviceEnvelope(JSON.parse(rawBody)); }
    catch { return deny(400, 'Encrypted employee envelope required'); }
    if (envelope.method !== request.method || envelope.path !== url.pathname || (!pipeline && envelope.agentId !== decodeURIComponent(route[1]))) return deny(403, 'Employee routing scope mismatch');
    const configuredTeams = workspaces.workspaces.filter(entry =>
      'employeeTeams' in entry && entry.employeeTeams?.some(team => team.managerDeviceId === envelope.sourceDeviceId || team.icDeviceIds.includes(envelope.sourceDeviceId))
    );
    if (configuredTeams.length !== 1) return deny(403, 'Employee team assignment unavailable');
    const workspace = configuredTeams[0];
    const assignments = selectEmployeeTeamAssignments(
      'deviceAssignments' in workspace ? (workspace.deviceAssignments ?? []) : [],
      'employeeTeams' in workspace ? (workspace.employeeTeams ?? []) : [],
      envelope.sourceDeviceId
    );
    const trustedPublicKeys = employeeTeamPublicKeys(assignments);
    const signed = await verifyThirdPartyDeviceRequest({
      request, bodySha256: createHash('sha256').update(rawBody).digest('hex'),
      expectedPath: url.pathname, expectedSignatureVersion: file ? 'asset-v1' : 'v1', trustedPublicKeys, env: {},
    });
    if (!signed.ok) return deny(signed.status, signed.code);
    if (signed.deviceId !== envelope.sourceDeviceId) return deny(403, 'Employee signing source mismatch');
    const targets = assignments.filter(entry => entry.primaryLaptopDeviceId === envelope.targetDeviceId && entry.agentId === envelope.agentId);
    if (targets.length !== 1 || !trustedPublicKeys.has(envelope.targetDeviceId)) return deny(403, 'Employee destination is not enrolled');
    if (!env.AGLIT_ARTIFACTS) return deny(503, 'Employee replay protection unavailable');
    const nonceKey = createHash('sha256').update(JSON.stringify([signed.deviceId, request.headers.get('x-aglit-request-nonce')])).digest('hex');
    const claimed = await env.AGLIT_ARTIFACTS.put(`employee-delegation/nonces/${nonceKey}`, '1', { onlyIf: { etagDoesNotMatch: '*' } });
    if (!claimed) return deny(409, 'Employee request nonce consumed');
    return { kind: file ? 'file' : pipeline ? 'pipeline' : 'task', targetDeviceId: envelope.targetDeviceId, rawBody, ...(file ? { byteCount } : {}) };
  } catch { return deny(503, 'Employee delegation authorization unavailable'); }
}
