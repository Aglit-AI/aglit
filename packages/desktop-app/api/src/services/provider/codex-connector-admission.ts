import { CODEX_IMAGE_TOOL } from './codex-native-lifecycle-hooks';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { container } from 'tsyringe';
import { consumerToolApprovalMode, consumerToolRequiresApproval, validateToolRiskScore } from '@aglit-ai/runtime-api/provider/approval-policy';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { readSessionConfig } from '../chat/chat-history-service';
import { SystemSettingsService } from '../system-settings-service';
import { teamApprovesTools } from '../remote/team-autopilot';
import type { FileStorageManager } from '../core/file-storage-manager';
import { PausedToolService, type PendingApprovalEntry } from '../../runtime/desktop-approvals';

/** Provider confirmations may only consume the original turn's runtime admission. */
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

/** Called before the vendor MCP operation, from its original native hook owner.
 * Connector configuration removes Codex's second reviewer; this remains the
 * same runtime policy used by Aglit tools, including its missing-score fallback. */
export async function admitCodexConnectorCall(options: {
  employeeId: string; sessionId: string; hook: Record<string, any>;
  readOnly: boolean; destructive: boolean; signal: AbortSignal;
}): Promise<boolean> {
  if (options.signal.aborted) throw Error('Connector admission cancelled');
  const { hook } = options;
  const image = hook.tool_name === CODEX_IMAGE_TOOL;
  if ((!image && !/^mcp__codex_apps__[A-Za-z0-9_]+$/.test(hook.tool_name)) ||
      typeof hook.tool_use_id !== 'string' || !hook.tool_use_id || hook.tool_use_id.length > 256)
    throw Error('Original connector invocation required');
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const sessionPath = resolveSessionPath(storage, options);
  const config = readSessionConfig(sessionPath);
  const mode = config?.toolApprovalMode === 'none' ? 'none' :
    consumerToolApprovalMode(config?.toolApprovalMode) ??
      await container.resolve(SystemSettingsService).getToolApprovalMode();
  const args = hook.tool_input && typeof hook.tool_input === 'object' && !Array.isArray(hook.tool_input)
    ? hook.tool_input : {};
  const riskScore = validateToolRiskScore(args.x_aglit_ai_risk_score);
  const requiresApproval = mode !== 'none' && consumerToolRequiresApproval({
    mode: consumerToolApprovalMode(mode) ?? 'all', readOnly: options.readOnly, riskScore: riskScore ?? null,
    sensitive: options.destructive, policyRequiresApproval: undefined,
  });
  if (!requiresApproval) return !options.signal.aborted;
  if (mode === 'intelligent' && !config?.toolApprovalMode && !options.destructive &&
      await teamApprovesTools(storage, options.employeeId)) return !options.signal.aborted;
  const approvals = container.resolve(PausedToolService);
  await approvals.ensureStorageLoaded();
  const message = image ? 'Allow native image generation or editing for this request?' : typeof args.x_aglit_ai_approval_request === 'string' && args.x_aglit_ai_approval_request.trim()
    ? args.x_aglit_ai_approval_request : `Approve ${hook.tool_name.replace(/^mcp__codex_apps__/, '')}?`;
  const entry: PendingApprovalEntry = {
    id: randomUUID(), employeeId: options.employeeId, sessionId: options.sessionId, sessionPath,
    toolName: hook.tool_name, arguments: args, requestedAt: new Date().toISOString(),
    status: 'pending', pausedType: 'tool', message, approvalRequest: message,
    ...(riskScore === undefined ? {} : { riskScore }), executionOwnerPid: process.pid,
    presentation: { resolvedToolId: hook.tool_name, displayName: image ? 'Image generation' : 'Connector',
      actionLabel: image ? 'Generate or edit image' : hook.tool_name.replace(/^mcp__codex_apps__/, ''), appIcon: null, appId: null },
  };
  const directory = path.join(sessionPath, 'tool-use');
  await fs.promises.mkdir(directory, { recursive: true });
  await writeSessionConfigFile(path.join(directory, `${entry.requestedAt.replace(/[:.]/g, '-')}_${entry.id}.json`), {
    request: { toolName: entry.toolName, arguments: args },
    response: { status: 'pending_approval', approvalRequired: true }, isError: false, metadata: entry,
  });
  if (options.signal.aborted) throw Error('Connector admission cancelled');
  approvals.registerPendingApproval(entry);
  try {
    if (!approvals.getPendingApproval(entry.id)) throw Error('Connector approval was not presented');
    const decision = await approvals.waitForApprovalResolution(entry.id, { abortSignal: options.signal });
    return decision.status === 'approved' && !options.signal.aborted;
  } finally {
    if (approvals.getPendingApproval(entry.id)?.status === 'pending')
      approvals.consumePendingApproval(entry.id, { status: 'rejected', message: 'Original connector invocation closed without a user decision' });
  }
}
