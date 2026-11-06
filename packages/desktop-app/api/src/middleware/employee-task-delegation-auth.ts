import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { prepareRemoteChannelResponse, admitPreparedRemoteChannel } from './remote-channel-principal';
import type { Request, Response } from 'express';
import { createHash, createPublicKey } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import {
  parseEmployeeTaskRequest,
  employeeTeamPublicKeys,
  parseEmployeeCapacityRequest,
  parseEmployeeAttentionReportRequest,
  parseEmployeeDeferredResultRequest,
  parseEmployeeTaskDiscoveryRequest,
  parseEmployeeTaskContinuationRequest,
  parseEmployeeFileTransferManifest,
  resolveEmployeeDelegationAssignments,
} from '@aglit-ai/types/employee-task-delegation';
import {
  managedDeviceEncryptedByteCount,
  openManagedDeviceEnvelope,
  parseManagedDeviceEnvelope,
} from '@aglit-ai/crypto/managed-device-request';
const { verifyThirdPartyDeviceRequest } =
  require('../../../../public-api/src/worker/third-party-api/device-signature-auth') as {
    verifyThirdPartyDeviceRequest: (input: Record<string, unknown>) => Promise<any>;
  };
import { FileStorageManager } from '../services/core/file-storage-manager';
import { TaskService } from '../services/task/task-service';
import { getManagedWorkspaceDeviceAssignments } from '../services/workspace/workspace-service';
import { approvedEnrollmentTeam } from '../services/remote/team-enrollment-state';
import { currentEnrollmentTeam } from '../services/remote/team-enrollment-trust';
import { assertEmployeeTaskBinding } from '../services/devices/employee-task-binding';
import { authorizeEmployeeFileTransfer } from '../services/asset/employee-file-transfer-scope';
import { validateGeneratedToolInput } from '../services/tool/tool-input-schema-validation';
import { readEmployeeDeferredTaskResult } from '../services/devices/employee-deferred-task-result';
import { resolveWorkspaceScope } from '../services/tool/first-party-providers/system/tools/workspace-scope';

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
    !req.body?.delegation &&
    req.body?.kind !== 'aglit-device-e2ee'
  )
    return false;
  const routePath = req.originalUrl || req.url;
  const file = req.method === 'PUT';
  const route = (
    file
      ? /^\/remote-access\/api\/session-assets\/([^/]+)\/([^/]+)\/(e2ee\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/
      : /^\/remote-access\/api\/agents\/([^/]+)\/tools\/execute$/
  ).exec(routePath);
  const deny = (status: number, error: string) => {
    res.status(status).json({ error });
    return true;
  };
  if (!route || (!file && req.method !== 'POST'))
    return deny(403, 'Employee operation scope denied');
  try {
    // Verify the sender using only installed team keys before opening any private payload.
    const manifestHeader = String(req.headers['x-aglit-employee-file-manifest'] ?? '');
    if (file && (!manifestHeader || manifestHeader.length > 32768 || !/^[A-Za-z0-9_-]+$/.test(manifestHeader)))
      return deny(400, 'Invalid sealed employee manifest');
    const rawBody = file
      ? new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(manifestHeader, 'base64url'))
      : JSON.stringify(req.body);
    if (file && Buffer.from(rawBody).toString('base64url') !== manifestHeader)
      return deny(400, 'Invalid sealed employee manifest');
    const envelope = parseManagedDeviceEnvelope(file ? JSON.parse(rawBody) : req.body);
    if (JSON.stringify(envelope) !== rawBody || envelope.method !== req.method || envelope.path !== routePath || envelope.employeeId !== route[1])
      return deny(403, 'Sealed employee route mismatch');
    const storage = container.resolve(FileStorageManager);
    const configuredTeam = await resolveWorkspaceScope(storage, {});
    if (!configuredTeam.workspaceId) return deny(403, 'Employee team is not configured');
    const assignments = await getManagedWorkspaceDeviceAssignments(
      storage, configuredTeam.workspaceId, envelope.sourceDeviceId
    );
    let trustedPublicKeys = employeeTeamPublicKeys(assignments);
    if (await approvedEnrollmentTeam(storage)) {
      const team = await currentEnrollmentTeam(storage, envelope.targetDeviceId);
      if (!team) return deny(403, 'Current enrolled team required');
      const peers = new Map(team.computers.map(peer => [peer.deviceId,
        createPublicKey(peer.publicKey).export({ type: 'spki', format: 'der' }).toString('base64')]));
      trustedPublicKeys = new Map([...trustedPublicKeys].filter(([id, key]) => peers.get(id) ===
        createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64')));
    }
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers))
      if (typeof value === 'string') headers.set(key, value);
    const signed = await verifyThirdPartyDeviceRequest({
      request: new globalThis.Request(new URL(routePath, 'https://employee.invalid'), {
        method: req.method, headers,
      }),
      expectedPath: routePath,
      bodySha256: hash(rawBody),
      expectedSignatureVersion: file ? 'asset-v1' : 'v1',
      trustedPublicKeys,
      env: {},
    });
    if (!signed.ok) return deny(signed.status, signed.code);
    if (signed.deviceId !== envelope.sourceDeviceId)
      return deny(403, 'Employee signing source mismatch');
    const targetKey = trustedPublicKeys.get(envelope.targetDeviceId);
    if (!targetKey) return deny(403, 'Employee destination key is not enrolled');
    const privateKey = await fs.readFile(path.join(storage.userDataPath, 'app-rsa-key.pem'), 'utf8');
    const localDer = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
    const targetDer = createPublicKey(targetKey).export({ format: 'der', type: 'spki' });
    if (!localDer.equals(targetDer)) return deny(403, 'Employee destination identity mismatch');
    const opened = openManagedDeviceEnvelope(envelope, privateKey, { method: req.method, path: routePath });
    // The shared responder also seals authorization failures and immediate continuation replies.
    prepareRemoteChannelResponse(req, res, {
      kind: 'managed-device', requestNonce: envelope.requestId,
      sealResponse: (payload, status) => opened.response(payload, status),
    });
    req.body = opened.payload;
    if (!file && ['employee/ticket','employee/ticket-state'].includes(req.body?.method)) {
      const {reserveAuthorityTicket,readTeamTicketState,validTicketTaskId} = await import('../services/task/team-task-ticket');
      const state = req.body.method === 'employee/ticket-state';
      if (!req.body || (state ? Object.keys(req.body).join(',') !== 'method' : Object.keys(req.body).sort().join(',') !== 'method,taskId' || !validTicketTaskId(req.body.taskId)))
        return deny(400,'Invalid team ticket request');
      const target = assignments.filter(entry => entry.primaryLaptopDeviceId === envelope.targetDeviceId && entry.employeeId === route[1]);
      if (target.length !== 1) return deny(403,'Ticket authority destination mismatch');
      res.json({result:state ? await readTeamTicketState(storage,envelope.sourceDeviceId,envelope.targetDeviceId) : await reserveAuthorityTicket(storage,req.body.taskId,envelope.sourceDeviceId,envelope.targetDeviceId)});
      return true;
    }
    const manifest = file ? parseEmployeeFileTransferManifest(opened.payload) : null;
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
    const attention = !file && req.body?.method === 'employee/attention' ? parseEmployeeAttentionReportRequest(req.body) : null;
    const result = !file && req.body?.method === 'employee/result' ? parseEmployeeDeferredResultRequest(req.body) : null;
    const parsed = file || capacity || continuation || discovery || attention || result ? null : parseEmployeeTaskRequest(req.body);
    const authScope =
      continuation?.continuation ??
      discovery?.delegation ??
      capacity?.delegation ??
      attention?.delegation ??
      result?.delegation ??
      manifest?.delegation ??
      parsed!.delegation;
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
    const reverse = manifest?.direction === 'to_manager' || Boolean(attention);
    const sourceId = reverse ? authScope.targetDeviceId : authScope.sourceDeviceId;
    const targetId = reverse ? authScope.sourceDeviceId : authScope.targetDeviceId;
    if (envelope.sourceDeviceId !== sourceId || envelope.targetDeviceId !== targetId)
      return deny(403, 'Employee sealed direction mismatch');
    const relationship = resolveEmployeeDelegationAssignments(authScope, assignments);
    // The verified key belongs to this registry-selected team. Resolve the destination
    // once; reporting lines and historical control-session metadata grant no access.
    if (!relationship || route[1] !== (reverse ? relationship.manager.employeeId : relationship.employee.employeeId))
      return deny(403, 'Employee destination assignment mismatch');
    if (result) {
      const tasks = container.resolve(TaskService);
      assertEmployeeTaskBinding(
        await tasks.getTaskForLifecycle(result.taskId),
        result.delegation,
        'get_run'
      );
      const runs = await tasks.listTaskRuns(result.taskId);
      if (!runs.some(run => run.id === result.runId))
        return deny(403, 'Employee result run scope mismatch');
      // Use the same audit location as the original signed task invocation. The
      // authenticated key/task/run binding above grants the read; config is no ACL.
      const auditSessionId = `${result.taskId}-peer-${hash(JSON.stringify([
        signed.deviceId, result.delegation.originSessionId,
      ])).slice(0, 16)}`;
      const sessionPath = employeeStoragePath(storage.userDataPath, result.delegation.employeeId, 'sessions', auditSessionId);
      const config = JSON.parse(await fs.readFile(path.join(sessionPath, 'session-config.json'), 'utf8'));
      if (config.employeeId !== result.delegation.employeeId || config.sessionId !== auditSessionId)
        return deny(403, 'Employee result audit location mismatch');
      const claimsRoot = path.join(storage.userDataPath, 'employee-delegation', 'requests');
      await fs.mkdir(claimsRoot, { recursive: true });
      const claimPath = path.join(claimsRoot, hash(JSON.stringify([signed.deviceId, 'result', result])));
      try {
        await fs.writeFile(claimPath, '1', { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
          return deny(409, 'Employee request already consumed');
        throw error;
      }
      res.json({ result: await readEmployeeDeferredTaskResult(
        storage.userDataPath, result.delegation.employeeId, result
      ) });
      return true;
    }
    if (attention) {
      const { admitEmployeeAttentionReport, readAttentionReceipt } = await import('../services/devices/employee-attention-report');
      const admitted = await admitEmployeeAttentionReport(storage, attention, relationship!.manager);
      const claimsRoot = path.join(storage.userDataPath, 'employee-delegation', 'requests');
      await fs.mkdir(claimsRoot, { recursive: true });
      const claimPath = path.join(claimsRoot, hash(JSON.stringify([signed.deviceId, 'attention', authScope])) + '.json');
      try {
        await fs.writeFile(claimPath, JSON.stringify({ report: attention, receivedAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const originalClaim = await readAttentionReceipt(claimPath) as { report?: unknown };
        if (JSON.stringify(originalClaim.report) !== JSON.stringify(attention))
          return deny(409, 'Original attention request identity changed');
        // A consumed delivery cannot create another manager invocation. Recover
        // its original retained response/message, or leave a concrete blocker.
        try {
          const retained = await readAttentionReceipt(`${claimPath}.result`);
          if (!retained || typeof retained !== 'object' || !Array.isArray((retained as {content?: unknown}).content))
            return deny(503, 'Original attention result unavailable');
          res.json({ result: retained });
          return true;
        } catch (readError) {
          if ((readError as NodeJS.ErrnoException).code !== 'ENOENT') throw readError;
        }
        const recovered = await admitted.recover();
        if (!recovered) return deny(409, 'Original attention delivery is uncertain; inspect the existing manager message before recovery');
        res.json({ result: recovered });
        return true;
      }
      const result = await admitted.deliver();
      const encoded = JSON.stringify(result);
      if (Buffer.byteLength(encoded) > 65536) throw new Error('Original attention response exceeds retention bound');
      await fs.writeFile(`${claimPath}.result`, encoded, { flag: 'wx', mode: 0o600 });
      res.json({ result });
      return true;
    }
    if (continuation) {
      const continuationScope = continuation.continuation;
      const tasks = container.resolve(TaskService);
      const task = await tasks.getTaskForLifecycle(continuationScope.employeeTaskId);
      const metadata = task?.sequence?.tool?.config?.metadata as
        | Record<string, unknown>
        | undefined;
      const persisted = metadata?.employeeTaskDelegation;
      const runs = await tasks.listTaskRuns(continuationScope.employeeTaskId);
      assertEmployeeTaskBinding(task, continuationScope, 'get');
      if (
        !runs.some(
          run =>
            run.id === continuationScope.employeeRunId &&
            (run.chatSessionId ?? run.sessionId) === continuationScope.employeeSessionId
        )
      )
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
      admitPreparedRemoteChannel(req);
      authenticated.add(req);
      return true;
    }
    const scope = manifest?.delegation ?? parsed!.delegation;
    if (manifest) {
      if (
        route[1] !== manifest.targetEmployeeId ||
        route[2] !== manifest.targetSessionId ||
        req.headers['content-type']?.split(';')[0] !== 'application/octet-stream' ||
        req.headers['content-encoding'] ||
        (req.headers['content-length'] &&
          req.headers['content-length'] !== String(managedDeviceEncryptedByteCount(manifest.byteCount)))
      )
        return deny(403, 'Employee file scope mismatch');
      await authorizeEmployeeFileTransfer(storage, manifest);
    } else {
      // A create request uses a signed task id and is claimed below before the
      // tool can mutate state. Hydrating the task catalog here is unnecessary for a task that
      // must not exist yet and can make admission depend on unrelated managed-task state.
      // Resource ownership applies to ordinary and historical tasks alike. The current
      // roster above decides manager permissions; task IDs and receipts grant no access.
      if (args!.action !== 'create') {
        const tasks = container.resolve(TaskService);
        const action = String(args!.action);
        const task = await tasks.getTaskForLifecycle(scope.employeeTaskId);
        assertEmployeeTaskBinding(task, scope, action);
        const runId = args!.runId ?? args!.run_id;
        const sessionId = args!.session_id;
        if (runId || sessionId) {
          const runs = await tasks.listTaskRuns(scope.employeeTaskId);
          if (
            !runs.some(
              run =>
                (!runId || run.id === runId) &&
                (!sessionId || (run.chatSessionId ?? run.sessionId) === sessionId)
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
        JSON.stringify({
          delegation: scope,
          receivedAt: new Date().toISOString(),
        }),
        { flag: 'wx', mode: 0o600 }
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        return deny(409, 'Employee request already consumed');
      throw error;
    }
    if (manifest) {
      (req as EmployeeAuthenticatedRequest).employeeFileTransfer = {
        manifest,
        claimPath,
        routeAssetPath: route[3],
        bodyStream: opened.decryptStream(req, manifest.byteCount),
      };
    } else {
      // This is an audit location, not a second authorization database. Separate
      // teammate origins without persisting or comparing a mutable delegation snapshot.
      const sessionId = `${scope.employeeTaskId}-peer-${hash(JSON.stringify([
        signed.deviceId, scope.originSessionId,
      ])).slice(0, 16)}`;
      const targetEmployeeId = scope.employeeId;
      const sessionPath = employeeStoragePath(storage.userDataPath, targetEmployeeId, 'sessions', sessionId);
      await fs.mkdir(sessionPath, { recursive: true });
      const configPath = path.join(sessionPath, 'session-config.json');
      const config = {
        employeeId: targetEmployeeId,
        sessionId,
      };
      try {
        await fs.writeFile(configPath, JSON.stringify(config), {
          flag: 'wx',
          mode: 0o600,
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      (req as EmployeeAuthenticatedRequest).employeeTaskDelegation = scope;
      req.body = {
        ...parsed,
        _meta: {
          sessionId,
          sessionPath,
          requestedToolExecutionId: scope.requestId,
        },
      };
    }
    admitPreparedRemoteChannel(req);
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
