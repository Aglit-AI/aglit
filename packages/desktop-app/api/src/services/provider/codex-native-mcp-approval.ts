import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { container } from 'tsyringe';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import type { PendingApprovalEntry } from '../../runtime/desktop-approvals';
import type { FileStorageManager } from '../core/file-storage-manager';

/** Only confirmation-only forms can be answered by Approve/Reject. Never invent form values. */
export function validateMcpConfirmation(request: any, threadId: string, turnId: string): void {
  if (!threadId || !turnId || request?.threadId !== threadId || request.turnId !== turnId)
    throw new Error('MCP approval is not bound to the active native turn; no user decision was made');
  const schema = request.requestedSchema;
  if (!['form', 'openai/form'].includes(request.mode) ||
      request.serverName !== 'codex_apps' ||
      typeof request.message !== 'string' || !request.message.trim() || request.message.length > 32000 ||
      !schema || schema.type !== 'object' || !schema.properties ||
      typeof schema.properties !== 'object' || Array.isArray(schema.properties) ||
      Object.keys(schema.properties).length ||
      (schema.required != null && (!Array.isArray(schema.required) || schema.required.length)) ||
      Object.keys(schema).some(key => !['$schema', 'type', 'properties', 'required', 'additionalProperties', 'title', 'description'].includes(key)))
    throw new Error('MCP approval requires an unsupported input form; no user decision was made');
}

/** Wait on the original native RPC using the same durable approval controls as Aglit tools. */
export async function requestCodexMcpApproval(options: {
  employeeId: string; sessionId: string; request: any; threadId: string; turnId: string; signal: AbortSignal;
}): Promise<{ action: 'accept' | 'decline'; content?: Record<string, never>; _meta?: Record<string, string> }> {
  validateMcpConfirmation(options.request, options.threadId, options.turnId);
  if (options.signal.aborted) throw new Error('MCP approval cancelled; no user decision was made');
  const { PausedToolService } = await import('../../runtime/desktop-approvals');
  const approvals = container.resolve(PausedToolService);
  await approvals.ensureStorageLoaded();
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const sessionPath = resolveSessionPath(storage, options);
  const entry: PendingApprovalEntry = {
    id: randomUUID(), employeeId: options.employeeId, sessionId: options.sessionId, sessionPath,
    toolName: 'native_mcp_confirmation', presentation: {
      resolvedToolId: 'native_mcp_confirmation', displayName: 'Connector approval',
      actionLabel: 'Approve connector request', appIcon: null, appId: null,
    },
    arguments: options.request, requestedAt: new Date().toISOString(), status: 'pending', pausedType: 'tool',
    message: options.request.message, approvalRequest: options.request.message, executionOwnerPid: process.pid,
  };
  const directory = path.join(sessionPath, 'tool-use');
  await fs.promises.mkdir(directory, { recursive: true });
  const filePath = path.join(directory, `${entry.requestedAt.replace(/[:.]/g, '-')}_${entry.id}.json`);
  await writeSessionConfigFile(filePath, {
    request: { toolName: entry.toolName, arguments: entry.arguments },
    response: { status: 'pending_approval', approvalRequired: true }, isError: false, metadata: entry,
  });
  let registered = false;
  try {
    if (options.signal.aborted) throw new Error('MCP approval cancelled; no user decision was made');
    approvals.registerPendingApproval(entry);
    registered = Boolean(approvals.getPendingApproval(entry.id));
    if (!registered)
      throw new Error('MCP approval could not be presented; no user decision was made');
    const resolution = await approvals.waitForApprovalResolution(entry.id, { abortSignal: options.signal });
    if (resolution.status === 'approved') return { action: 'accept', content: {} };
    if (resolution.status === 'rejected') return {
      action: 'decline', _meta: { decision_source: 'approval_control',
        reason: resolution.entry?.message || 'The connector request was explicitly rejected' },
    };
    throw new Error('MCP approval cancelled; no user decision was made');
  } finally {
    if (!registered) await writeSessionConfigFile(filePath, {
      request: { toolName: entry.toolName, arguments: entry.arguments },
      response: { status: 'rejected', message: 'MCP approval closed before presentation; no user decision was made' },
      isError: true, metadata: { ...entry, status: 'rejected', isExecuting: false, resolvedAt: new Date().toISOString() },
    });
    if (approvals.getPendingApproval(entry.id)?.status === 'pending')
      approvals.consumePendingApproval(entry.id, { status: 'rejected', message: 'Original native MCP approval closed without a user decision' });
  }
}
