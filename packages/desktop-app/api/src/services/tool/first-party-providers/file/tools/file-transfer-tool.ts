import { createHash } from 'node:crypto';
import type { CallToolResult } from '@aglit-ai/types';
import type { EmployeeFileTransferReceipt } from '@aglit-ai/types/generated/runtime-api-types';
import { parseEmployeeFileTransferManifest } from '@aglit-ai/types/employee-task-delegation';
import { createManagedDeviceRequestHeaders, readManagedDeviceIdentity } from '@aglit-ai/crypto/managed-device-request';
import { getPublicApiBaseUrl } from '../../../../../config/remote-config';
import { resolveEmployeeTransferSource } from '../../../../asset/employee-file-transfer-scope';
import { withVerifiedFileStream } from '../../../../asset/verified-file-transfer';
import type { ToolExecutionContext } from '../../../tool-provider-types';

export class FileTransferTool {
  async execute(_terminalService: unknown, args: Record<string, unknown>, context?: ToolExecutionContext): Promise<CallToolResult> {
    if (!context || typeof args.asset_name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}(?![\s\S])/.test(args.asset_name)) {
      throw new Error('Transfer requires current task context and safe asset_name');
    }
    const target = await resolveEmployeeTransferSource(args, context);
    const controller = new AbortController();
    const cancel = () => controller.abort(context.abortSignal?.reason);
    if (context.abortSignal?.aborted) cancel();
    else context.abortSignal?.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(() => controller.abort(new Error('Employee file transfer timed out')), 120_000);
    timeout.unref?.();
    try {
      return await withVerifiedFileStream(target.sourcePath, controller.signal, async file => {
        const manifest = parseEmployeeFileTransferManifest({
          ...target.manifestScope, assetPath: `transfers/${target.manifestScope.delegation.requestId}/${args.asset_name}`,
          byteCount: file.byteCount, sha256: file.sha256,
        });
        const toEmployee = manifest.direction === 'to_employee';
        const sourceDeviceId = toEmployee ? manifest.delegation.sourceDeviceId : manifest.delegation.targetDeviceId;
        const destinationDeviceId = toEmployee ? manifest.delegation.targetDeviceId : manifest.delegation.sourceDeviceId;
        const identity = readManagedDeviceIdentity(target.storage.userDataPath, sourceDeviceId);
        const rawJson = JSON.stringify(manifest);
        const requestPath = `/remote-access/api/session-assets/${manifest.targetAgentId}/${manifest.targetSessionId}/${manifest.assetPath}`;
        const url = new URL(requestPath, getPublicApiBaseUrl());
        if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Employee file transfer requires HTTPS');
        const headers = createManagedDeviceRequestHeaders({
          method: 'PUT', signedPath: requestPath, deviceId: identity.deviceId, privateKey: identity.privateKey,
          signatureVersion: 'asset-v1', bodySha256: createHash('sha256').update(rawJson).digest('hex'),
        });
        const response = await fetch(url, {
          method: 'PUT', redirect: 'error', signal: controller.signal,
          headers: { ...headers, 'content-type': 'application/octet-stream', 'content-length': String(file.byteCount),
            'x-aglit-employee-file-manifest': Buffer.from(rawJson).toString('base64url') },
          body: file.stream as unknown as BodyInit, duplex: 'half',
        } as RequestInit & { duplex: 'half' });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`Employee file transfer failed (${response.status}); inspect receiving task before retrying`);
        }
        const receipt = await response.json() as EmployeeFileTransferReceipt;
        const assetUrl = `/session-assets/${manifest.targetAgentId}/${manifest.targetSessionId}/${manifest.assetPath}`;
        if (receipt.success !== true || receipt.deviceId !== destinationDeviceId || receipt.agentId !== manifest.targetAgentId ||
          receipt.sessionId !== manifest.targetSessionId || receipt.taskId !== manifest.targetTaskId ||
          receipt.requestId !== manifest.delegation.requestId || receipt.assetPath !== manifest.assetPath ||
          receipt.sessionAssetUrl !== assetUrl || receipt.byteCount !== file.byteCount || receipt.sha256 !== file.sha256 ||
          typeof receipt.filePath !== 'string' || receipt.source?.deviceId !== sourceDeviceId ||
          receipt.source.agentId !== context.agentId || receipt.source.sessionId !== context.sessionId ||
          receipt.source.employeeTaskId !== manifest.delegation.employeeTaskId || receipt.source.assetPath !== manifest.sourceAssetPath) {
          throw new Error('Employee transfer returned an invalid scoped receipt');
        }
        return {
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ action: 'transfer', ...receipt, employeeId: args.employee_id }) }],
          _meta: { action: 'transfer', fileTransfer: receipt, receivingEmployeeId: args.employee_id },
        };
      });
    } finally {
      clearTimeout(timeout);
      context.abortSignal?.removeEventListener('abort', cancel);
    }
  }
}
