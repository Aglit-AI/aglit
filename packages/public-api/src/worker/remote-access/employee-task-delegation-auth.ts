import type { R2Bucket } from '@cloudflare/workers-types';
import { createHash } from 'node:crypto';
import {
  parseEmployeeTaskRequest,
  employeeDelegationValidationMessage,
  parseEmployeeCapacityRequest,
  parseEmployeeTaskDiscoveryRequest,
  isEmployeeTaskDiscoveryAuthorized,
  parseEmployeeTaskContinuationRequest,
  employeeTaskCreationRequestId,
  decodeEmployeeFileTransferManifestHeader,
  isEmployeeTaskDelegationAuthorized,
  isEmployeePeerCoordinationAuthorized,
  resolveEmployeeDelegationAssignments,
  resolveEmployeePeerAssignments,
  type EmployeeTaskDelegation,
  type EmployeeCapacityScope,
  type EmployeeTaskContinuationScope,
} from '@aglit-ai/types/employee-task-delegation';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import workspaces from '../generated-enterprise-workspaces.json';
import devices from '../registered-device-catalog.json';
import managed from '../managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from '../managed-device-registry-types';
import { verifyThirdPartyDeviceRequest } from '../third-party-api/device-signature-auth';

const TASK_ROUTE = /^\/remote-access\/api\/agents\/([^/]+)\/tools\/execute$/;
const FILE_ROUTE = /^\/remote-access\/api\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/;
export type AuthenticatedEmployeeRequest = {
  delegation: EmployeeTaskDelegation | EmployeeCapacityScope | EmployeeTaskContinuationScope;
  kind: 'task' | 'file' | 'capacity' | 'continuation' | 'discovery';
  targetDeviceId: string;
  rawBody: string;
  byteCount?: number;
};

/** Called by the single public pre-dispatch boundary, before resolving any target. */
export async function authenticateEmployeeRequest(
  request: Request,
  env: { AGLIT_ARTIFACTS?: R2Bucket }
): Promise<AuthenticatedEmployeeRequest | Response | null> {
  const url = new URL(request.url);
  const file = request.method === 'PUT';
  const route = file ? FILE_ROUTE.exec(url.pathname) : TASK_ROUTE.exec(url.pathname);
  if (
    !route ||
    (!file && request.method !== 'POST') ||
    (!request.headers.has('x-aglit-device-id') &&
      !request.headers.has('x-aglit-employee-file-manifest'))
  )
    return null;
  const deny = (status: number, error: string) => Response.json({ error }, { status });
  try {
    if (url.search) return deny(400, 'Employee delegation does not accept query scope');
    let scope: EmployeeTaskDelegation | EmployeeCapacityScope | EmployeeTaskContinuationScope,
      rawBody: string,
      byteCount: number | undefined;
    let capacity = false;
    let discovery = false;
    let continuation = false;
    let taskAction: string | undefined;
    let actualSourceDeviceId: string, targetDeviceId: string, targetAgentId: string;
    let direction: 'to_employee' | 'to_manager' = 'to_employee';
    let parsingJson = false;
    try {
      if (file) {
        const decoded = decodeEmployeeFileTransferManifestHeader(
          request.headers.get('x-aglit-employee-file-manifest') ?? ''
        );
        const manifest = decoded.manifest;
        scope = manifest.delegation;
        rawBody = decoded.rawJson;
        byteCount = manifest.byteCount;
        direction = manifest.direction;
        targetAgentId = manifest.targetAgentId;
        if (
          route[2] !== manifest.targetSessionId ||
          route[3] !== manifest.assetPath ||
          request.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream' ||
          request.headers.has('content-encoding')
        )
          return deny(403, 'Employee file scope mismatch');
        const length = request.headers.get('content-length');
        if (length && length !== String(byteCount))
          return deny(400, 'Employee file byte count mismatch');
      } else {
        rawBody = await request.clone().text();
        parsingJson = true;
        const body = JSON.parse(rawBody);
        parsingJson = false;
        capacity = body?.method === 'employee/capacity';
        discovery = body?.method === 'employee/tasks';
        continuation = body?.method === 'employee/continuation';
        if (continuation) {
          scope = parseEmployeeTaskContinuationRequest(body).continuation;
          targetAgentId = scope.agentId;
        } else if (discovery) {
          scope = parseEmployeeTaskDiscoveryRequest(body).delegation;
          targetAgentId = scope.agentId;
        } else if (capacity) {
          scope = parseEmployeeCapacityRequest(body).delegation;
          targetAgentId = scope.agentId;
        } else {
          const parsed = parseEmployeeTaskRequest(body);
          scope = parsed.delegation;
          direction = 'to_employee';
          targetAgentId = scope.agentId;
          taskAction = String(parsed.params.arguments.action ?? '');
          if (parsed.params.arguments.action === 'create') {
            const expected =
              'et-' +
              createHash('sha256')
                .update(
                  JSON.stringify([
                    scope.workspaceId,
                    scope.managerEmployeeId,
                    scope.employeeId,
                    scope.sourceDeviceId,
                    scope.targetDeviceId,
                    scope.agentId,
                    parsed.delegation.originSessionId,
                    employeeTaskCreationRequestId(parsed.delegation),
                  ])
                )
                .digest('hex')
                .slice(0, 40);
            if (parsed.delegation.employeeTaskId !== expected)
              return deny(403, 'Employee task creation scope mismatch');
          }
        }
      }
      actualSourceDeviceId =
        direction === 'to_manager' ? scope.targetDeviceId : scope.sourceDeviceId;
      targetDeviceId = direction === 'to_manager' ? scope.sourceDeviceId : scope.targetDeviceId;
      if (route[1] !== targetAgentId) return deny(403, 'Employee agent scope mismatch');
    } catch (error) {
      // Contract-only message: no raw error, request values, headers, or signature data.
      return Response.json(
        {
          error: 'Invalid employee delegation request',
          message: employeeDelegationValidationMessage(error, parsingJson),
        },
        { status: 400 }
      );
    }
    const signed = await verifyThirdPartyDeviceRequest({
      request,
      bodySha256: createHash('sha256').update(rawBody).digest('hex'),
      expectedPath: url.pathname,
      expectedSignatureVersion: file ? 'asset-v1' : 'v1',
      env: {},
    });
    if (!signed.ok) return deny(signed.status, signed.code);
    if (signed.deviceId !== actualSourceDeviceId)
      return deny(403, 'Employee signing source mismatch');
    const registry = normalizeManagedDeviceRegistry(managed);
    const source = registry.find(entry => entry.deviceId === actualSourceDeviceId);
    const target = registry.find(entry => entry.deviceId === targetDeviceId);
    const owner = target?.remoteAccess?.ownerUserId || target?.remoteAccess?.registeredByUserId;
    if (
      !target?.deviceIdentity?.publicKey ||
      source?.remoteAccess?.enabled === false ||
      target.remoteAccess?.enabled === false ||
      owner !== 'google_100000000000000000001' ||
      signed.ownerUserId !== owner
    )
      return deny(403, 'Employee device ownership denied');
    const workspace = workspaces.workspaces.find(entry => entry.workspaceId === scope.workspaceId);
    const assignments =
      workspace && 'deviceAssignments' in workspace ? (workspace.deviceAssignments ?? []) : [];
    const catalog = normalizeRegisteredDeviceCatalog(devices);
    const relationship = resolveEmployeeDelegationAssignments(scope, assignments);
    const peer = continuation ? null : resolveEmployeePeerAssignments(scope, assignments);
    const managerAuthorized =
      Boolean(relationship) &&
      isEmployeeTaskDelegationAuthorized(scope, assignments, catalog) &&
      targetAgentId ===
        (direction === 'to_manager'
          ? relationship!.manager.agentId
          : relationship!.employee.agentId);
    const peerAction = file ? 'get' : capacity ? 'capacity' : taskAction;
    const peerAuthorized =
      !managerAuthorized &&
      direction === 'to_employee' &&
      Boolean(peer) &&
      isEmployeePeerCoordinationAuthorized(scope, assignments, catalog, peerAction) &&
      targetAgentId === peer!.recipient.agentId;
    const discoveryAuthorized =
      discovery && isEmployeeTaskDiscoveryAuthorized(scope, assignments, catalog);
    if (discovery ? !discoveryAuthorized : !managerAuthorized && !peerAuthorized) {
      return deny(403, 'Manager employee relationship denied');
    }
    if (!env.AGLIT_ARTIFACTS) return deny(503, 'Employee replay protection unavailable');
    const nonceKey = createHash('sha256')
      .update(JSON.stringify([signed.deviceId, request.headers.get('x-aglit-request-nonce')]))
      .digest('hex');
    const claimed = await env.AGLIT_ARTIFACTS.put(`employee-delegation/nonces/${nonceKey}`, '1', {
      onlyIf: { etagDoesNotMatch: '*' },
    });
    if (!claimed) return deny(409, 'Employee request nonce consumed');
    return {
      delegation: scope,
      kind: file
        ? 'file'
        : continuation
          ? 'continuation'
          : discovery
            ? 'discovery'
            : capacity
              ? 'capacity'
              : 'task',
      targetDeviceId,
      rawBody,
      ...(file ? { byteCount } : {}),
    };
  } catch {
    return deny(503, 'Employee delegation authorization unavailable');
  }
}
