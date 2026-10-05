import type { Request, Response } from 'express';
import { createHash, createPublicKey } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import {
  parseEmployeeTaskRequest,
  parseEmployeeCapacityRequest,
  parseEmployeeTaskDiscoveryRequest,
  isEmployeeTaskDiscoveryAuthorized,
  parseEmployeeTaskContinuationRequest,
  parseEmployeeTaskDelegation,
  employeeTaskCreationRequestId,
  decodeEmployeeFileTransferManifestHeader,
  isEmployeeTaskDelegationAuthorized,
  isEmployeePeerCoordinationAuthorized,
  resolveEmployeeDelegationAssignments,
  resolveEmployeePeerAssignments,
  type EmployeeTaskDelegation,
  type EmployeeFileTransferManifest,
} from '@aglit-ai/types/employee-task-delegation';
import { normalizeRegisteredDeviceCatalog } from '@aglit-ai/types/device-registration';
import managed from '../../../../public-api/src/worker/managed-device-registry.json';
import catalog from '../../../../public-api/src/worker/registered-device-catalog.json';
type EmployeeRegistryEntry = {
  deviceId: string;
  deviceIdentity?: { publicKey?: string };
  remoteAccess?: { enabled?: boolean; ownerUserId?: string; registeredByUserId?: string };
};
const { normalizeManagedDeviceRegistry } =
  require('../../../../public-api/src/worker/managed-device-registry-types') as {
    normalizeManagedDeviceRegistry: (value: unknown) => EmployeeRegistryEntry[];
  };
const { verifyThirdPartyDeviceRequest } =
  require('../../../../public-api/src/worker/third-party-api/device-signature-auth') as {
    verifyThirdPartyDeviceRequest: (input: Record<string, unknown>) => Promise<any>;
  };
import { FileStorageManager } from '../services/core/file-storage-manager';
import { TaskService } from '../services/task/task-service';
import { getManagedWorkspaceDeviceAssignments } from '../services/workspace/workspace-service';
import {
  assertEmployeeTaskBinding,
  isEmployeeContinuationRecoveryMatch,
} from '../services/devices/employee-task-binding';
import { authorizeEmployeeFileTransfer } from '../services/asset/employee-file-transfer-scope';
import { validateGeneratedToolInput } from '../services/tool/tool-input-schema-validation';
import { verifyRemoteWorkerIdentity } from '../utils/remote-worker-identity';

import {
  authenticatedEmployeeRequests as authenticated,
  type EmployeeAuthenticatedRequest,
} from './employee-task-principal';
export {
  hasAuthenticatedEmployeeTaskDelegation as hasAuthenticatedEmployeeDelegation,
  hasAuthenticatedEmployeeTaskDelegation,
  getAuthenticatedEmployeeTaskDelegation,
} from './employee-task-principal';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** The employee principal is installed only here, before dispatch and before resources are created. */
export async function authenticateEmployeeTaskDelegation(
  req: Request,
  res: Response
): Promise<boolean> {
  if (authenticated.has(req)) return true;
  if (
    !req.headers['x-aglit-device-id'] &&
    !req.headers['x-aglit-employee-file-manifest'] &&
    !req.body?.delegation
  )
    return false;
  const routePath = req.originalUrl || req.url;
  const file = req.method === 'PUT';
  const route = (
    file
      ? /^\/remote-access\/api\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/
      : /^\/remote-access\/api\/agents\/([^/]+)\/tools\/execute$/
  ).exec(routePath);
  const deny = (status: number, error: string) => {
    res.status(status).json({ error });
    return true;
  };
  if (!route || (!file && req.method !== 'POST'))
    return deny(403, 'Employee operation scope denied');
  try {
    const decoded = file
      ? decodeEmployeeFileTransferManifestHeader(
          String(req.headers['x-aglit-employee-file-manifest'] ?? '')
        )
      : null;
    const continuation =
      !file && req.body?.method === 'employee/continuation'
        ? parseEmployeeTaskContinuationRequest(req.body)
        : null;
    const capacity =
      !file && req.body?.method === 'employee/capacity'
        ? parseEmployeeCapacityRequest(req.body)
        : null;
    const discovery =
      !file && req.body?.method === 'employee/tasks'
        ? parseEmployeeTaskDiscoveryRequest(req.body)
        : null;
    const parsed =
      file || capacity || continuation || discovery ? null : parseEmployeeTaskRequest(req.body);
    const authScope =
      continuation?.continuation ??
      discovery?.delegation ??
      capacity?.delegation ??
      decoded?.manifest.delegation ??
      parsed!.delegation;
    const manifest = decoded?.manifest;
    const rawBody = decoded?.rawJson ?? JSON.stringify(req.body);
    const args = parsed?.params.arguments;
    if (args) {
      // These two values are signed employee-handoff metadata consumed by TaskTool at runtime.
      // They are intentionally absent from the public p1_task schema, so validate the canonical
      // task input without them after parseEmployeeTaskRequest has checked the delegated contract.
      const canonicalTaskArgs = { ...args };
      delete canonicalTaskArgs.delegation_message;
      delete canonicalTaskArgs.estimated_duration_minutes;
      if (!validateGeneratedToolInput('p1_task', canonicalTaskArgs).ok)
        return deny(400, 'Invalid canonical task input');
    }
    const proofRequest = Object.create(req) as Request & { rawBody: string };
    proofRequest.rawBody = rawBody;
    if (
      !verifyRemoteWorkerIdentity(proofRequest, {
        email: '',
        userId: null,
        authMode: 'employee-delegation',
      }).ok
    ) {
      return deny(401, 'Employee worker identity denied');
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers))
      if (typeof value === 'string') headers.set(key, value);
    const signed = await verifyThirdPartyDeviceRequest({
      request: new globalThis.Request(`https://employee.invalid${routePath}`, {
        method: req.method,
        headers,
      }),
      expectedPath: routePath,
      bodySha256: hash(rawBody),
      expectedSignatureVersion: file ? 'asset-v1' : 'v1',
      env: {},
    });
    if (!signed.ok) return deny(signed.status, signed.code);
    const reverse = manifest?.direction === 'to_manager';
    const targetId = reverse ? authScope.sourceDeviceId : authScope.targetDeviceId;
    if (signed.deviceId !== (reverse ? authScope.targetDeviceId : authScope.sourceDeviceId))
      return deny(403, 'Employee signing source mismatch');
    const registry = normalizeManagedDeviceRegistry(managed);
    const source = registry.find(entry => entry.deviceId === signed.deviceId);
    const target = registry.find(entry => entry.deviceId === targetId);
    const owner = target?.remoteAccess?.ownerUserId || target?.remoteAccess?.registeredByUserId;
    if (
      !target?.deviceIdentity?.publicKey ||
      source?.remoteAccess?.enabled === false ||
      target.remoteAccess?.enabled === false ||
      owner !== 'google_100000000000000000001' ||
      signed.ownerUserId !== owner
    )
      return deny(403, 'Employee ownership denied');
    const storage = container.resolve(FileStorageManager);
    const localDer = createPublicKey(
      await fs.readFile(path.join(storage.userDataPath, 'app-rsa-key.pem'))
    ).export({ format: 'der', type: 'spki' });
    const targetDer = createPublicKey(target.deviceIdentity.publicKey).export({
      format: 'der',
      type: 'spki',
    });
    if (!localDer.equals(targetDer)) return deny(403, 'Employee destination identity mismatch');
    const assignments = await getManagedWorkspaceDeviceAssignments(storage, authScope.workspaceId);
    const deviceCatalog = normalizeRegisteredDeviceCatalog(catalog);
    const relationship = resolveEmployeeDelegationAssignments(authScope, assignments);
    const peer = continuation ? null : resolveEmployeePeerAssignments(authScope, assignments);
    const managerAuthorized =
      Boolean(relationship) &&
      isEmployeeTaskDelegationAuthorized(authScope, assignments, deviceCatalog) &&
      route[1] === (reverse ? relationship!.manager.agentId : relationship!.employee.agentId);
    const peerAuthorized =
      !managerAuthorized &&
      !reverse &&
      Boolean(peer) &&
      isEmployeePeerCoordinationAuthorized(
        authScope,
        assignments,
        deviceCatalog,
        file
          ? 'get'
          : file
            ? 'get'
            : capacity
              ? 'capacity'
              : typeof args?.action === 'string'
                ? args.action
                : undefined
      ) &&
      route[1] === peer!.recipient.agentId;
    const discoveryAuthorized =
      Boolean(discovery) &&
      isEmployeeTaskDiscoveryAuthorized(authScope, assignments, deviceCatalog) &&
      route[1] === authScope.agentId;
    if (discovery ? !discoveryAuthorized : !managerAuthorized && !peerAuthorized)
      return deny(403, 'Employee relationship denied');
    if (continuation) {
      const continuationScope = continuation.continuation;
      const tasks = container.resolve(TaskService);
      const task = await tasks.getDelegatedTaskForExecution(continuationScope.employeeTaskId);
      const metadata = task?.sequence?.tool?.config?.metadata as
        | Record<string, unknown>
        | undefined;
      const persisted = parseEmployeeTaskDelegation(metadata?.employeeTaskDelegation);
      const runs = await tasks.listTaskRuns(continuationScope.employeeTaskId);
      if (!task || !isEmployeeContinuationRecoveryMatch(persisted, continuationScope, runs))
        return deny(403, 'Employee continuation task or run mismatch');
      const claimsRoot = path.join(storage.userDataPath, 'employee-delegation', 'requests');
      await fs.mkdir(claimsRoot, { recursive: true });
      const claimPath = path.join(
        claimsRoot,
        hash(JSON.stringify([signed.deviceId, 'continuation', continuationScope])) + '.json'
      );
      try {
        await fs.writeFile(claimPath, JSON.stringify({ receivedAt: new Date().toISOString() }), {
          flag: 'wx',
          mode: 0o600,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
          return deny(409, 'Employee request already consumed');
        throw error;
      }
      res.json({ result: { delegation: persisted } });
      return true;
    }
    if (capacity || discovery) {
      // Relationship/owner/signature/destination proof above is the full read-only boundary.
      // Claim the request before exposing metadata; never create a synthetic control session.
      const claimsRoot = path.join(storage.userDataPath, 'employee-delegation', 'requests');
      await fs.mkdir(claimsRoot, { recursive: true });
      const claimPath = path.join(
        claimsRoot,
        hash(JSON.stringify([signed.deviceId, discovery ? 'discovery' : 'capacity', authScope])) +
          '.json'
      );
      try {
        await fs.writeFile(claimPath, JSON.stringify({ receivedAt: new Date().toISOString() }), {
          flag: 'wx',
          mode: 0o600,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
          return deny(409, 'Employee request already consumed');
        throw error;
      }
      if (discovery) (req as EmployeeAuthenticatedRequest).employeeTaskDiscovery = discovery;
      else (req as EmployeeAuthenticatedRequest).employeeCapacity = capacity!.delegation;
      authenticated.add(req);
      return true;
    }
    const scope = decoded?.manifest.delegation ?? parsed!.delegation;
    if (manifest) {
      if (
        route[1] !== manifest.targetAgentId ||
        route[2] !== manifest.targetSessionId ||
        route[3] !== manifest.assetPath ||
        req.headers['content-type']?.split(';')[0] !== 'application/octet-stream' ||
        req.headers['content-encoding'] ||
        (req.headers['content-length'] &&
          req.headers['content-length'] !== String(manifest.byteCount))
      )
        return deny(403, 'Employee file scope mismatch');
      await authorizeEmployeeFileTransfer(storage, manifest);
    } else {
      if (
        args!.action === 'create' &&
        scope.employeeTaskId !==
          'et-' +
            hash(
              JSON.stringify([
                scope.workspaceId,
                scope.managerEmployeeId,
                scope.employeeId,
                scope.sourceDeviceId,
                scope.targetDeviceId,
                scope.agentId,
                scope.originSessionId,
                employeeTaskCreationRequestId(scope),
              ])
            ).slice(0, 40)
      )
        return deny(403, 'Employee task creation scope mismatch');
      // A create request uses a deterministic, signed task id and is claimed below before the
      // tool can mutate state. Hydrating the task catalog here is unnecessary for a task that
      // must not exist yet and can make admission depend on unrelated managed-task state.
      // Every operation on an existing task still proves its persisted employee binding.
      if (args!.action !== 'create') {
        const tasks = container.resolve(TaskService);
        assertEmployeeTaskBinding(
          await tasks.getDelegatedTaskForExecution(scope.employeeTaskId),
          scope,
          String(args!.action)
        );
        const runId = args!.runId ?? args!.run_id;
        const sessionId = args!.session_id;
        if (runId || sessionId) {
          const runs = await tasks.listTaskRuns(scope.employeeTaskId);
          if (
            !runs.some(
              run => (!runId || run.id === runId) && (!sessionId || run.chatSessionId === sessionId)
            )
          )
            return deny(403, 'Employee task run scope mismatch');
        }
      }
    }
    const claimsRoot = path.join(storage.userDataPath, 'employee-delegation', 'requests');
    await fs.mkdir(claimsRoot, { recursive: true });
    const claimPath = path.join(
      claimsRoot,
      hash(JSON.stringify([signed.deviceId, file ? 'file' : 'task', scope])) + '.json'
    );
    try {
      await fs.writeFile(
        claimPath,
        JSON.stringify({ delegation: scope, receivedAt: new Date().toISOString() }),
        { flag: 'wx', mode: 0o600 }
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        return deny(409, 'Employee request already consumed');
      throw error;
    }
    if (manifest) {
      (req as EmployeeAuthenticatedRequest).employeeFileTransfer = { manifest, claimPath };
    } else {
      const binding = { ...scope };
      delete (binding as Partial<EmployeeTaskDelegation>).requestId;
      delete (binding as Partial<EmployeeTaskDelegation>).creationRequestId;
      delete binding.canonicalTicketId;
      delete binding.canonicalTicketNumber;
      delete (binding as Record<string, unknown>).projectParentTaskId;
      // The task owner keeps the legacy control session so existing delegated tasks remain
      // resumable. Authorized teammates have a different signed source device and delegation
      // origin, so they must not be forced into that immutable owner session. Give each peer
      // delegation origin its own deterministic session instead of weakening the stored scope.
      const sessionId = peerAuthorized
        ? `${scope.employeeTaskId}-peer-${hash(JSON.stringify(binding)).slice(0, 16)}`
        : `${scope.employeeTaskId}-control`;
      const targetAgentId = scope.agentId;
      const sessionPath = path.join(
        storage.userDataPath,
        'agents',
        targetAgentId,
        'sessions',
        sessionId
      );
      await fs.mkdir(sessionPath, { recursive: true });
      const configPath = path.join(sessionPath, 'session-config.json');
      const config = {
        agentId: targetAgentId,
        sessionId,
        workspaceId: scope.workspaceId,
        employeeControlScope: binding,
      };
      try {
        await fs.writeFile(configPath, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const existing = JSON.parse(await fs.readFile(configPath, 'utf8'));
        // Canonical ticket adoption never changes the immutable control-session owner.
        if (existing.employeeControlScope) {
          delete existing.employeeControlScope.canonicalTicketId;
          delete existing.employeeControlScope.canonicalTicketNumber;
        }
        if (
          existing.agentId !== config.agentId ||
          existing.workspaceId !== config.workspaceId ||
          JSON.stringify(existing.employeeControlScope) !== JSON.stringify(binding)
        )
          return deny(403, 'Employee control session mismatch');
      }
      (req as EmployeeAuthenticatedRequest).employeeTaskDelegation = scope;
      req.body = {
        ...parsed,
        _meta: { sessionId, sessionPath, requestedToolExecutionId: scope.requestId },
      };
    }
    authenticated.add(req);
    return true;
  } catch (error) {
    console.warn(
      '[EmployeeTaskDelegation] Authorization failed:',
      error instanceof Error ? error.message : 'Unknown authorization error'
    );
    return deny(403, 'Employee delegation authorization failed');
  }
}
