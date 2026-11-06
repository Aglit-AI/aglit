import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { managedDeviceEncryptedByteCount } from '@aglit-ai/crypto/managed-device-request';
import type { EmployeeAuthenticatedRequest } from '../middleware/employee-task-principal';
import type { EmployeeFileTransferReceipt } from '@aglit-ai/types/generated/runtime-api-types';
import { hasAuthenticatedEmployeeDelegation } from '../middleware/employee-task-delegation-auth';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import type { FileStorageManager } from '../services/core/file-storage-manager';
import { getManagedWorkspaceDeviceAssignments } from '../services/workspace/workspace-service';
import { validateEmployeeTransferDestination } from '../services/asset/employee-file-transfer-scope';
import { publishVerifiedSessionAsset } from '../services/asset/verified-file-transfer';
import { requireConfiguredTeamId } from '../services/tool/first-party-providers/system/tools/workspace-scope';

export const createEmployeeSessionAssetUploadHandler =
  (storage: FileStorageManager) =>
  async (request: Request, res: Response): Promise<void> => {
    const req = request as RemoteAccessRequest & EmployeeAuthenticatedRequest;
    if (!hasAuthenticatedEmployeeDelegation(req) || !req.employeeFileTransfer) {
      res.status(403).json({ error: 'Authenticated employee transfer required' });
      return;
    }
    const { manifest, routeAssetPath, bodyStream } = req.employeeFileTransfer;
    const assetPath = Array.isArray(req.params.assetPath)
      ? req.params.assetPath.join('/')
      : req.params.assetPath;
    if (
      req.params.employeeId !== manifest.targetEmployeeId ||
      req.params.sessionId !== manifest.targetSessionId ||
      assetPath !== routeAssetPath
    ) {
      res.status(403).json({ error: 'Employee asset route scope mismatch' });
      return;
    }
    if (
      req.headers['content-type'] !== 'application/octet-stream' ||
      req.headers['content-encoding'] ||
      (req.headers['content-length'] !== undefined &&
        req.headers['content-length'] !== String(managedDeviceEncryptedByteCount(manifest.byteCount)))
    ) {
      res.status(400).json({ error: 'Binary content type and signed byte count required' });
      return;
    }
    let sessionRoot: string;
    let sourceEmployeeId: string;
    try {
      sessionRoot = await validateEmployeeTransferDestination(storage, manifest);
      const senderDeviceId =
        manifest.direction === 'to_employee'
          ? manifest.delegation.sourceDeviceId
          : manifest.delegation.targetDeviceId;
      const senders = (
        await getManagedWorkspaceDeviceAssignments(storage, await requireConfiguredTeamId(storage))
      ).filter(a => a.primaryLaptopDeviceId === senderDeviceId);
      if (senders.length !== 1) throw new Error('Source employee assignment unavailable');
      sourceEmployeeId = senders[0].employeeId;
    } catch {
      res.status(403).json({ error: 'Receiving task/session relationship denied' });
      return;
    }
    const controller = new AbortController();
    const abort = () => controller.abort(new Error('Employee asset transfer aborted'));
    req.once('aborted', abort);
    if (req.aborted) abort();
    let published = false;
    try {
      const file = await publishVerifiedSessionAsset({
        userDataPath: storage.userDataPath,
        sessionRoot,
        requestId: manifest.delegation.requestId,
        assetName: path.posix.basename(manifest.assetPath),
        byteCount: manifest.byteCount,
        sha256: manifest.sha256,
        stream: bodyStream,
        signal: controller.signal,
      });
      published = true;
      const toEmployee = manifest.direction === 'to_employee';
      const receipt: EmployeeFileTransferReceipt = {
        success: true,
        deviceId: toEmployee
          ? manifest.delegation.targetDeviceId
          : manifest.delegation.sourceDeviceId,
        employeeId: manifest.targetEmployeeId,
        sessionId: manifest.targetSessionId,
        taskId: manifest.targetTaskId,
        requestId: manifest.delegation.requestId,
        assetPath: manifest.assetPath,
        sessionAssetUrl: `/session-assets/${manifest.targetEmployeeId}/${manifest.targetSessionId}/${manifest.assetPath}`,
        ...file,
        source: {
          deviceId: toEmployee
            ? manifest.delegation.sourceDeviceId
            : manifest.delegation.targetDeviceId,
          employeeId: sourceEmployeeId,
          sessionId: manifest.sourceSessionId,
          employeeTaskId: manifest.delegation.employeeTaskId,
          ...(manifest.sourceAssetPath ? { assetPath: manifest.sourceAssetPath } : {}),
        },
      };
      await fs.writeFile(
        path.join(path.dirname(file.filePath), '.receipt.json'),
        JSON.stringify(receipt),
        { flag: 'wx', mode: 0o600 }
      );
      res.status(201).json(receipt);
    } catch (error) {
      if (!req.aborted && !res.headersSent)
        res.status((error as NodeJS.ErrnoException).code === 'EEXIST' ? 409 : 400).json({
          error: published
            ? 'Asset published but receipt unavailable; inspect receiving session before retrying'
            : 'Transfer rejected; no asset published',
        });
    } finally {
      req.removeListener('aborted', abort);
    }
  };
