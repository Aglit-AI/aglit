import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CallToolResult } from '@aglit-ai/types';
import type { EmployeeFileTransferReceipt } from '@aglit-ai/types/generated/runtime-api-types';
import { parseEmployeeFileTransferManifest } from '@aglit-ai/types/employee-task-delegation';
import { createManagedDeviceRequestHeaders, readManagedDeviceIdentity, sealManagedDeviceEnvelope, managedDeviceEncryptedByteCount } from '@aglit-ai/crypto/managed-device-request';
import { getPublicApiBaseUrl } from '../../../../../config/remote-config';
import { resolveEmployeeTransferSource } from '../../../../asset/employee-file-transfer-scope';
import { withVerifiedFileStream } from '../../../../asset/verified-file-transfer';
import type { ToolExecutionContext } from '../../../tool-provider-types';

export interface TransferFile { source_path: string; asset_name: string }
type TransferResult = TransferFile & ({ success: true; receipt: EmployeeFileTransferReceipt } | { success: false; error: string });
const SAFE_ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}(?![\s\S])/;
/** Validate the complete batch before resolving paths or sending any bytes. */
export function parseTransferFiles(args: Record<string, unknown>): TransferFile[] | undefined {
  if (args.files === undefined) return undefined;
  if (args.source_path !== undefined || args.asset_name !== undefined)
    throw new Error('Use files OR source_path and asset_name, not both');
  if (!Array.isArray(args.files) || !args.files.length || args.files.length > 32)
    throw new Error('files must contain 1–32 transfers');
  const names = new Set<string>();
  return args.files.map((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error(`files[${index}] must be an object`);
    const file = value as Record<string, unknown>;
    if (Object.keys(file).some(key => !['source_path', 'asset_name'].includes(key)) ||
        typeof file.source_path !== 'string' || !path.isAbsolute(file.source_path) ||
        typeof file.asset_name !== 'string' || !SAFE_ASSET_NAME.test(file.asset_name))
      throw new Error(`files[${index}] requires an absolute source_path and safe asset_name only`);
    const name = file.asset_name.toLowerCase();
    if (names.has(name)) throw new Error('Batch asset_name values must be case-insensitively unique');
    names.add(name);
    return { source_path: file.source_path, asset_name: file.asset_name };
  });
}
export class FileTransferTool {
  async execute(terminalService: unknown, args: Record<string, unknown>, context?: ToolExecutionContext): Promise<CallToolResult> {
    const files = parseTransferFiles(args);
    if (!files) return this.executeSingle(terminalService, args, context);
    if (!context?.id) throw new Error('Transfer requires current task context');
    let bytes = 0;
    // Authenticated scope and all local files must be valid before the first upload.
    const targets: Awaited<ReturnType<typeof resolveEmployeeTransferSource>>[] = [];
    for (let index = 0; index < files.length; index++) {
      context.abortSignal?.throwIfAborted();
      const target = await resolveEmployeeTransferSource(
        { ...args, ...files[index] }, { ...context, id: `${context.id}:file:${index}` }
      );
      const stat = await fs.stat(target.sourcePath);
      if (!stat.isFile() || (bytes += stat.size) > 256 * 1024 * 1024)
        throw new Error('Batch sources must be regular files totaling at most 256 MiB');
      targets.push(target);
    }
    const transfers: TransferResult[] = new Array(files.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(3, files.length) }, async () => {
      for (;;) {
        const index = next++;
        if (index >= files.length) return;
        try {
          const result = await this.executeSingle(terminalService, { ...args, ...files[index] },
            { ...context, id: `${context.id}:file:${index}` }, targets[index]);
          transfers[index] = { source_path: files[index].source_path, asset_name: files[index].asset_name,
            success: true, receipt: result._meta?.fileTransfer as EmployeeFileTransferReceipt };
        } catch (error) {
          transfers[index] = { source_path: files[index].source_path, asset_name: files[index].asset_name,
            success: false, error: error instanceof Error ? error.message : String(error) };
        }
      }
    }));
    const success = transfers.every(transfer => transfer.success === true);
    const data = { action: 'transfer', success, employeeId: args.employee_id, transfers,
      ...(!success ? { recovery: 'Keep successful receiver receipts. Inspect failed or unconfirmed transfers before retrying only those files; never resend the entire batch.' } : {}) };
    return { isError: !success, content: [{ type: 'text', text: JSON.stringify(data) }],
      structuredContent: data, _meta: { action: 'transfer', fileTransfers: transfers, receivingEmployeeId: args.employee_id } };
  }
  private async executeSingle(_terminalService: unknown, args: Record<string, unknown>, context?: ToolExecutionContext,
    resolvedTarget?: Awaited<ReturnType<typeof resolveEmployeeTransferSource>>): Promise<CallToolResult> {
    if (!context || typeof args.asset_name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}(?![\s\S])/.test(args.asset_name)) {
      throw new Error('Transfer requires current task context and safe asset_name');
    }
    const target = resolvedTarget ?? await resolveEmployeeTransferSource(args, context);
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
        const requestPath = `/remote-access/api/session-assets/${manifest.targetEmployeeId}/${manifest.targetSessionId}/e2ee/${randomUUID()}`;
        if (!target.targetPublicKey) throw new Error('Enrolled file destination encryption key required');
        const sealed = sealManagedDeviceEnvelope(manifest, target.targetPublicKey, {
          sourceDeviceId, targetDeviceId: destinationDeviceId, employeeId: manifest.targetEmployeeId, method: 'PUT', path: requestPath,
        });
        const rawJson = JSON.stringify(sealed.envelope);
        const url = new URL(requestPath, getPublicApiBaseUrl());
        if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('Employee file transfer requires HTTPS');
        const headers = createManagedDeviceRequestHeaders({
          method: 'PUT', signedPath: requestPath, deviceId: identity.deviceId, privateKey: identity.privateKey,
          signatureVersion: 'asset-v1', bodySha256: createHash('sha256').update(rawJson).digest('hex'),
        });
        const response = await fetch(url, {
          method: 'PUT', redirect: 'error', signal: controller.signal,
          headers: { ...headers, 'content-type': 'application/octet-stream', 'content-length': String(managedDeviceEncryptedByteCount(file.byteCount)),
            'x-aglit-employee-file-manifest': Buffer.from(rawJson).toString('base64url') },
          body: Readable.from(sealed.encryptStream(file.stream, file.byteCount)) as unknown as BodyInit, duplex: 'half',
        } as RequestInit & { duplex: 'half' });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error(`Employee file transfer failed (${response.status}); inspect receiving task before retrying`);
        }
        const receipt = sealed.openResponse(await response.json(), response.status) as EmployeeFileTransferReceipt;
        const assetUrl = `/session-assets/${manifest.targetEmployeeId}/${manifest.targetSessionId}/${manifest.assetPath}`;
        if (receipt.success !== true || receipt.deviceId !== destinationDeviceId || receipt.employeeId !== manifest.targetEmployeeId ||
          receipt.sessionId !== manifest.targetSessionId || receipt.taskId !== manifest.targetTaskId ||
          receipt.requestId !== manifest.delegation.requestId || receipt.assetPath !== manifest.assetPath ||
          receipt.sessionAssetUrl !== assetUrl || receipt.byteCount !== file.byteCount || receipt.sha256 !== file.sha256 ||
          typeof receipt.filePath !== 'string' || receipt.source?.deviceId !== sourceDeviceId ||
          receipt.source.employeeId !== context.employeeId || receipt.source.sessionId !== context.sessionId ||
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
