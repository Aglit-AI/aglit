import { AgentConfig, getToolSchema } from '@aglit-ai/types';
import path from 'path';
import { FileStorageManager } from '../core/file-storage-manager';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { ACTION_PRESENTATION_EXTENSION } from '../../utils/tool-schema-os-filter';
import { SystemSettingsServiceLike, normalizeOptionalString, isRecord } from './employee-tool-support';

export const NEVER_APPROVAL_TOOL_IDS = new Set(['p1_todo']);

export const NEVER_APPROVAL_SYSTEM_ACTIONS = new Set([
  'speak',
  'wait',
  'request_clarification',
  'respond_to_user',
  'request_user_input',
  'set_chat_title',
  'view_action_input_schema',
  'view_tool_result',
  'list_tools',
  'list_tool_names',
]);

export const extractAgentSessionFromPath = (
  candidatePath: string
): { employeeId: string; sessionId: string; sessionRoot: string } | null => {
  const trimmed = candidatePath.trim();
  if (!trimmed) {
    return null;
  }
  const parts = trimmed.split(/[\\/]+/).filter(Boolean);
  const agentsIndex = parts.findIndex(
    (part, index) =>
      part.toLowerCase() === 'agents' && parts[index + 2]?.toLowerCase() === 'sessions'
  );
  if (agentsIndex < 0) {
    return null;
  }
  const employeeId = parts[agentsIndex + 1];
  const sessionId = parts[agentsIndex + 3];
  if (!employeeId || !sessionId) {
    return null;
  }
  const sessionRootParts = parts.slice(0, agentsIndex + 4);
  const hasWindowsDrivePrefix = /^[a-z]:$/i.test(sessionRootParts[0] || '');
  const hasUnixAbsolutePrefix = trimmed.startsWith('/');
  const hasWindowsUncPrefix = trimmed.startsWith('\\\\');

  let sessionRoot = sessionRootParts.join(path.sep);
  if (hasWindowsUncPrefix) {
    sessionRoot = `\\\\${sessionRoot}`;
  } else if (!hasWindowsDrivePrefix && hasUnixAbsolutePrefix) {
    sessionRoot = `${path.sep}${sessionRoot}`;
  }

  return {
    employeeId,
    sessionId,
    sessionRoot: path.resolve(sessionRoot),
  };
};

export type ToolActionPresentationOverride = {
  displayName?: string;
  actionLabel?: string;
  appIcon?: string;
  appId?: string;
  resolvedToolId?: string;
  desktopAppleBundleId?: string;
  approvalPolicy?: IntelligentApprovalPolicy;
};

export type IntelligentApprovalPolicy = 'read_only' | 'reversible' | 'sensitive';

const coerceIntelligentApprovalPolicy = (value: unknown): IntelligentApprovalPolicy | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase().replace(/-/g, '_');
  if (normalized === 'read_only' || normalized === 'readonly') {
    return 'read_only';
  }
  if (normalized === 'reversible' || normalized === 'safe_reversible') {
    return 'reversible';
  }
  if (
    normalized === 'sensitive' ||
    normalized === 'requires_approval' ||
    normalized === 'approval_required'
  ) {
    return 'sensitive';
  }
  return null;
};

const getCaseInsensitiveRecordValue = (
  record: Record<string, unknown>,
  key: string
): unknown | null => {
  const normalizedKey = key.trim().toLowerCase();
  if (!normalizedKey) {
    return null;
  }
  for (const [entryKey, entryValue] of Object.entries(record)) {
    if (entryKey.trim().toLowerCase() === normalizedKey) {
      return entryValue;
    }
  }
  return null;
};

const coerceActionPresentationOverride = (
  value: unknown
): ToolActionPresentationOverride | null => {
  if (!isRecord(value)) {
    return null;
  }
  const displayName = normalizeOptionalString(value.displayName);
  const actionLabel = normalizeOptionalString(value.actionLabel);
  const appIcon = normalizeOptionalString(value.appIcon);
  const appId = normalizeOptionalString(value.appId);
  const resolvedToolId = normalizeOptionalString(value.resolvedToolId);
  const desktopAppleBundleId = normalizeOptionalString(value.desktopAppleBundleId);
  const approvalPolicy =
    coerceIntelligentApprovalPolicy(value.approvalPolicy) ??
    coerceIntelligentApprovalPolicy(value.x_aglit_ai_approval_policy);
  if (
    !displayName &&
    !actionLabel &&
    !appIcon &&
    !appId &&
    !resolvedToolId &&
    !desktopAppleBundleId &&
    !approvalPolicy
  ) {
    return null;
  }
  return {
    ...(displayName ? { displayName } : {}),
    ...(actionLabel ? { actionLabel } : {}),
    ...(appIcon ? { appIcon } : {}),
    ...(appId ? { appId } : {}),
    ...(resolvedToolId ? { resolvedToolId } : {}),
    ...(desktopAppleBundleId ? { desktopAppleBundleId } : {}),
    ...(approvalPolicy ? { approvalPolicy } : {}),
  };
};

export const getActionPresentationFromInputSchema = (
  inputSchema: Record<string, unknown> | undefined,
  args: Record<string, any>,
  platform: NodeJS.Platform
): ToolActionPresentationOverride | null => {
  const action = normalizeOptionalString(args.action);
  if (!action) {
    return null;
  }

  if (!isRecord(inputSchema)) {
    return null;
  }

  const properties = isRecord(inputSchema.properties) ? inputSchema.properties : null;
  const actionSchema =
    properties && isRecord(properties.action)
      ? (properties.action as Record<string, unknown>)
      : null;
  if (!actionSchema) {
    return null;
  }

  const presentationMapRaw = actionSchema[ACTION_PRESENTATION_EXTENSION];
  if (!isRecord(presentationMapRaw)) {
    return null;
  }

  let actionEntry = getCaseInsensitiveRecordValue(presentationMapRaw, action);
  if (!actionEntry) {
    const normalizedAction = action.trim().toLowerCase();
    for (const entry of Object.values(presentationMapRaw)) {
      if (!isRecord(entry)) {
        continue;
      }
      const canonicalAction = normalizeOptionalString(entry.canonicalAction)?.toLowerCase();
      if (canonicalAction && canonicalAction === normalizedAction) {
        actionEntry = entry;
        break;
      }
    }
  }
  if (!actionEntry) {
    return null;
  }

  const platformKey = platform.toLowerCase();
  if (isRecord(actionEntry)) {
    const platformEntry =
      getCaseInsensitiveRecordValue(actionEntry, platformKey) ??
      getCaseInsensitiveRecordValue(actionEntry, 'default') ??
      getCaseInsensitiveRecordValue(actionEntry, 'all');
    if (platformEntry && isRecord(platformEntry)) {
      return coerceActionPresentationOverride(platformEntry);
    }
    return coerceActionPresentationOverride(actionEntry);
  }

  return null;
};

const getGenericActionPresentation = (
  toolName: string,
  args: Record<string, any>,
  platform: NodeJS.Platform
): ToolActionPresentationOverride | null => {
  const inputSchema = getToolSchema(toolName)?.inputSchema as Record<string, unknown> | undefined;
  return getActionPresentationFromInputSchema(inputSchema, args, platform);
};

export const getSchemaActionPresentation = (
  toolName: string,
  args: Record<string, any>,
  platform: NodeJS.Platform
): ToolActionPresentationOverride | null => {
  return getGenericActionPresentation(toolName, args, platform);
};

export interface EmployeeToolApprovalPolicyPorts {
  getAgent: (employeeId: string, options?: {
    skipReload?: boolean;
    skipProviderHydration?: boolean;
}) => Promise<AgentConfig | null>;
  isRootAgent: (employeeId: string) => boolean;
  requireToolsProviderService: () => ToolsProviderService;
  storageManager: FileStorageManager;
  systemSettingsService: SystemSettingsServiceLike | undefined;
  toolsProviderService: ToolsProviderService | null;
}
