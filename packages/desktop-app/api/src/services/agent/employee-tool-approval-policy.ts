import * as crypto from 'crypto';
import * as fs from 'fs';
import type { ToolApprovalMode } from '@aglit-ai/types';
import { AgentConfig, AgentToolContext, getToolSchema } from '@aglit-ai/types';
import path from 'path';
import { readSessionConfig } from '../chat/chat-history-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { getSessionAutoApproveTools } from '../chat/chat-orchestrator-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { ProviderTool } from '../tool/tool-provider-types';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { validateToolInputArgs } from '../../utils/tool-input-validation';
import { consumerToolApprovalMode, consumerToolRequiresApproval } from '@aglit-ai/runtime-api/provider/approval-policy';
import { ACTION_PRESENTATION_EXTENSION } from '../../utils/tool-schema-os-filter';
import { getAppIconBase64 } from '../core/window/window-management-service';
import { ensureSessionReadLink, inferMimeTypeFromPath, persistFilePreviewAsset } from '../tool/first-party-providers/file/file-tool-service';
import { SystemSettingsServiceLike, customToolPreviewDebugLog, normalizeToolIdentifier, normalizeOptionalString, resolveWebsiteFaviconUrl, isRecord, splitToolPreviewPayloadMeta, buildApprovalRequest } from './employee-tool-support';

const NEVER_APPROVAL_TOOL_IDS = new Set(['p1_todo']);

const NEVER_APPROVAL_SYSTEM_ACTIONS = new Set([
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




const extractAgentSessionFromPath = (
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


type ToolActionPresentationOverride = {
  displayName?: string;
  actionLabel?: string;
  appIcon?: string;
  appId?: string;
  resolvedToolId?: string;
  desktopAppleBundleId?: string;
  approvalPolicy?: IntelligentApprovalPolicy;
};


type IntelligentApprovalPolicy = 'read_only' | 'reversible' | 'sensitive';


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


const getActionPresentationFromInputSchema = (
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


const getSchemaActionPresentation = (
  toolName: string,
  args: Record<string, any>,
  platform: NodeJS.Platform
): ToolActionPresentationOverride | null => {
  return getGenericActionPresentation(toolName, args, platform);
};

interface EmployeeToolApprovalPolicyPorts {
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

/** Applies generated tool presentation, preview and approval policy. */
export class EmployeeToolApprovalPolicy {

  constructor(private readonly ports: EmployeeToolApprovalPolicyPorts) {}


  async getCustomToolActionPresentationFromSchema(params: {
    normalizedToolName: string;
    args: Record<string, any>;
  }): Promise<ToolActionPresentationOverride | null> {
    const toolsProvider = this.ports.toolsProviderService;
    if (!toolsProvider) {
      return null;
    }

    const candidates: Array<{ toolId: string; actionArgs: Record<string, any> }> = [];
    if (params.normalizedToolName === 'p1_custom') {
      const customToolId = normalizeOptionalString(params.args?.x_aglit_tool_name);
      const payload = isRecord(params.args?.payload)
        ? (params.args.payload as Record<string, any>)
        : null;
      if (customToolId && payload) {
        candidates.push({ toolId: customToolId, actionArgs: payload });
      }
    } else if (params.normalizedToolName.startsWith('custom_')) {
      candidates.push({ toolId: params.normalizedToolName, actionArgs: params.args });
    }

    for (const candidate of candidates) {
      try {
        const customTool = await toolsProvider.findTool(candidate.toolId);
        if (!customTool) {
          continue;
        }
        const inputSchema = isRecord(customTool.inputSchema)
          ? (customTool.inputSchema as Record<string, unknown>)
          : undefined;
        const presentation = getActionPresentationFromInputSchema(
          inputSchema,
          candidate.actionArgs,
          process.platform
        );
        if (!presentation) {
          continue;
        }

        const displayName =
          presentation.displayName ??
          normalizeOptionalString(customTool.displayName) ??
          normalizeOptionalString(customTool.name) ??
          undefined;
        const resolvedToolId =
          presentation.resolvedToolId ??
          normalizeOptionalString(customTool.name) ??
          normalizeOptionalString(customTool.id) ??
          candidate.toolId;
        const appIcon =
          presentation.appIcon ??
          normalizeOptionalString((customTool as { appIcon?: string }).appIcon);
        const appId =
          presentation.appId ?? normalizeOptionalString((customTool as { appId?: string }).appId);

        return {
          ...presentation,
          ...(displayName ? { displayName } : {}),
          ...(resolvedToolId ? { resolvedToolId } : {}),
          ...(appIcon ? { appIcon } : {}),
          ...(appId ? { appId } : {}),
        };
      } catch {
        // Best-effort presentation fallback from custom tool schema.
      }
    }

    return null;
  }


  async applySchemaActionPresentation(params: {
    toolName: string;
    args: Record<string, any>;
    displayName: string;
    resolvedToolId: string;
    appIcon: string | null;
  }): Promise<{
    displayName: string;
    resolvedToolId: string;
    appIcon: string | null;
    actionLabel: string | null;
    appId: string | null;
    desktopAppleBundleId: string | null;
  }> {
    const normalizedToolName = normalizeToolIdentifier(params.toolName);
    const actionPresentation = getSchemaActionPresentation(
      normalizedToolName,
      params.args,
      process.platform
    );
    const customSchemaPresentation =
      actionPresentation ??
      (await this.getCustomToolActionPresentationFromSchema({
        normalizedToolName,
        args: params.args,
      }));
    const fallbackPresentation =
      customSchemaPresentation;
    if (!fallbackPresentation) {
      return {
        displayName: params.displayName,
        resolvedToolId: params.resolvedToolId,
        appIcon: params.appIcon,
        actionLabel: null,
        appId: null,
        desktopAppleBundleId: null,
      };
    }

    let appIcon = fallbackPresentation.appIcon ?? params.appIcon;
    if (!fallbackPresentation.appIcon && fallbackPresentation.appId) {
      try {
        appIcon = normalizeOptionalString(await getAppIconBase64(fallbackPresentation.appId)) ?? appIcon;
      } catch {
        // Best-effort icon lookup; retain null if unavailable.
      }
    }

    return {
      displayName: fallbackPresentation.displayName ?? params.displayName,
      resolvedToolId: fallbackPresentation.resolvedToolId ?? params.resolvedToolId,
      appIcon,
      actionLabel: fallbackPresentation.actionLabel ?? null,
      appId: fallbackPresentation.appId ?? null,
      desktopAppleBundleId: fallbackPresentation.desktopAppleBundleId ?? null,
    };
  }


  getToolOperation(args: Record<string, any> | undefined): string | undefined {
    if (!args) {
      return undefined;
    }
    const rawAction = typeof args.action === 'string' ? args.action.trim() : undefined;
    if (rawAction === 'desktop_session' && typeof args.desktop_action === 'string') {
      const normalized = args.desktop_action.trim();
      return normalized.length > 0 ? normalized : undefined;
    }
    const rawOperation = args.operation ?? args.action;
    if (typeof rawOperation !== 'string') {
      return undefined;
    }
    const normalized = rawOperation.trim();
    return normalized.length > 0 ? normalized : undefined;
  }


  resolveToolContextOverrides(
    agentConfig: AgentConfig,
    tool: ProviderTool,
    requestedToolName: string
  ): {
    override: AgentToolContext | undefined;
    defaultOverride: AgentToolContext | undefined;
  } {
    const contexts: Record<string, AgentToolContext | undefined> =
      agentConfig.toolIdToAgentSpecificToolContext || {};
    const override = contexts[tool.id] || contexts[tool.name || ''] || contexts[requestedToolName];
    const defaultOverride = contexts.__default__;
    return { override, defaultOverride };
  }


  resolveAutoExecuteSetting(setting: unknown, operation?: string): boolean | undefined {
    if (typeof setting === 'boolean') {
      return setting;
    }
    if (Array.isArray(setting)) {
      if (!operation) {
        return false;
      }
      return setting.includes(operation);
    }
    return undefined;
  }


  async enrichPendingApprovalPreviewArgs(params: {
    employeeId: string;
    sessionId?: string;
    resolvedToolId: string;
    args: Record<string, any>;
    previewArgs: Record<string, any>;
  }): Promise<Record<string, any>> {
    const { employeeId, sessionId, resolvedToolId, args, previewArgs } = params;
    if (resolvedToolId !== 'p1_file' || args.action !== 'view' || !sessionId) {
      return previewArgs;
    }

    const rawFilePath = typeof args.file_path === 'string' ? args.file_path.trim() : '';
    if (!rawFilePath || !path.isAbsolute(rawFilePath) || !fs.existsSync(rawFilePath)) {
      return previewArgs;
    }

    let stats: fs.Stats;
    try {
      stats = fs.statSync(rawFilePath);
    } catch {
      return previewArgs;
    }
    if (!stats.isFile()) {
      return previewArgs;
    }

    const nextPreviewArgs = { ...previewArgs };

    if (typeof nextPreviewArgs.sessionReadPath !== 'string' || !nextPreviewArgs.sessionReadPath) {
      try {
        const sessionRead = await ensureSessionReadLink({
          sourcePath: rawFilePath,
          employeeId,
          sessionId,
        });
        nextPreviewArgs.sessionReadPath = sessionRead.sessionReadPath;
      } catch {
        // Best-effort only; keep fallback path rendering if the mirror cannot be created.
      }
    }

    const mimeType = inferMimeTypeFromPath(rawFilePath).toLowerCase();
    const isImageFile = mimeType.startsWith('image/');
    if (!isImageFile) {
      return nextPreviewArgs;
    }

    if (typeof nextPreviewArgs.sessionAssetUri !== 'string' || !nextPreviewArgs.sessionAssetUri) {
      try {
        const previewAsset = await persistFilePreviewAsset({
          sourcePath: rawFilePath,
          employeeId,
          sessionId,
          subdirectory: 'file-previews',
        });
        nextPreviewArgs.sessionAssetUri = previewAsset.sessionAssetUri;
        if (typeof nextPreviewArgs.imagePath !== 'string' || !nextPreviewArgs.imagePath) {
          nextPreviewArgs.imagePath = previewAsset.sessionAssetUri;
        }
      } catch {
        // Fall back to the session read link or host-file proxy if preview persistence fails.
      }
    }

    return nextPreviewArgs;
  }


  async enrichPendingApprovalPreviewPayload(params: {
    employeeId: string;
    sessionId?: string;
    resolvedToolId: string;
    args: Record<string, any>;
    previewPayload: Record<string, unknown> | null;
  }): Promise<Record<string, unknown> | null> {
    return params.previewPayload;
  }


  isExecuteToolsWrapperAction(params: {
    toolName?: string | null;
    resolvedToolId?: string | null;
    args?: Record<string, any>;
  }): boolean {
    const normalizedToolId = normalizeToolIdentifier(
      params.resolvedToolId ?? params.toolName ?? ''
    ).toLowerCase();
    if (normalizedToolId !== 'p1_system') {
      return false;
    }
    const operation = this.getToolOperation(params.args)?.toLowerCase();
    return operation === 'execute_tools';
  }


  doesToolInputSchemaSupportAction(inputSchema: unknown, action: string | null): boolean {
    const normalizedAction = normalizeOptionalString(action)?.toLowerCase();
    if (!normalizedAction) {
      return true;
    }

    const supportsFromSchema = (schema: Record<string, unknown>): boolean => {
      const properties = isRecord(schema.properties) ? schema.properties : null;
      const actionSchema =
        properties && isRecord(properties.action)
          ? (properties.action as Record<string, unknown>)
          : null;
      if (!actionSchema) {
        return true;
      }

      const actionConst =
        typeof actionSchema.const === 'string' ? actionSchema.const.trim().toLowerCase() : '';
      if (actionConst) {
        return actionConst === normalizedAction;
      }

      const actionEnum = Array.isArray(actionSchema.enum)
        ? actionSchema.enum.filter(
            (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
          )
        : [];
      if (actionEnum.length > 0) {
        return actionEnum.some(entry => entry.trim().toLowerCase() === normalizedAction);
      }

      return true;
    };

    if (!isRecord(inputSchema)) {
      return true;
    }

    if (Array.isArray(inputSchema.oneOf) && inputSchema.oneOf.length > 0) {
      return inputSchema.oneOf.some(
        variant => isRecord(variant) && supportsFromSchema(variant as Record<string, unknown>)
      );
    }

    return supportsFromSchema(inputSchema);
  }


  async resolveMcpProviderPrefixTool(params: {
    toolsProvider: ToolsProviderService;
    requestedToolName: string;
    args?: Record<string, any>;
  }): Promise<ProviderTool | null> {
    const normalizedRequested = normalizeOptionalString(params.requestedToolName)?.toLowerCase();
    if (!normalizedRequested || !normalizedRequested.startsWith('mcp__')) {
      return null;
    }

    const segments = normalizedRequested.split('__').filter(Boolean);
    if (segments.length !== 2) {
      return null;
    }

    let allTools: ProviderTool[] = [];
    try {
      allTools = await params.toolsProvider.getAllProviderTools();
    } catch {
      return null;
    }

    const prefix = `${normalizedRequested}__`;
    let candidates = allTools.filter(tool => {
      const toolName = normalizeOptionalString(tool.name)?.toLowerCase();
      const toolId = normalizeOptionalString(tool.id)?.toLowerCase();
      return Boolean(
        (toolName && toolName.startsWith(prefix)) || (toolId && toolId.startsWith(prefix))
      );
    });

    if (candidates.length === 0) {
      return null;
    }

    const requestedAction = normalizeOptionalString(params.args?.action);
    if (requestedAction) {
      const actionCandidates = candidates.filter(candidate =>
        this.doesToolInputSchemaSupportAction(candidate.inputSchema, requestedAction)
      );
      if (actionCandidates.length === 1) {
        return actionCandidates[0];
      }
      if (actionCandidates.length > 0) {
        candidates = actionCandidates;
      }
    }

    if (candidates.length === 1) {
      return candidates[0];
    }

    return null;
  }


  async enrichExecuteToolsBatchPreviewArgs(params: {
    employeeId: string;
    sessionId?: string;
    agentConfig: AgentConfig;
    toolApprovalMode: ToolApprovalMode;
    args: Record<string, any>;
    includePreview?: boolean;
  }): Promise<Record<string, any>> {
    const {
      employeeId,
      sessionId,
      agentConfig,
      toolApprovalMode,
      args,
      includePreview = true,
    } = params;
    const rawCalls = Array.isArray(args.calls) ? args.calls : null;
    if (!rawCalls || rawCalls.length === 0) {
      return args;
    }

    const toolsProvider = this.ports.requireToolsProviderService();
    const enrichedCalls = await Promise.all(
      rawCalls.map(async rawCall => {
        if (!rawCall || typeof rawCall !== 'object' || Array.isArray(rawCall)) {
          return rawCall;
        }

        const toolRecord = rawCall as Record<string, any>;
        const argumentsRecord =
          toolRecord.arguments && typeof toolRecord.arguments === 'object'
            ? { ...(toolRecord.arguments as Record<string, any>) }
            : {};
        const effectiveToolName = normalizeOptionalString(toolRecord.name);
        if (!effectiveToolName) {
          return rawCall;
        }

        const requestedToolExecutionId =
          normalizeOptionalString(toolRecord.callId) ?? crypto.randomUUID();

        const effectiveReason =
          normalizeOptionalString(toolRecord.x_aglit_ai_tool_reason) ??
          normalizeOptionalString(argumentsRecord.x_aglit_ai_tool_reason);
        const effectiveApprovalRequest =
          normalizeOptionalString(toolRecord.x_aglit_ai_approval_request) ??
          normalizeOptionalString(toolRecord.x_aglit_approval_request) ??
          normalizeOptionalString(argumentsRecord.x_aglit_ai_approval_request) ??
          normalizeOptionalString(argumentsRecord.x_aglit_approval_request);

        let childResolvedToolId = effectiveToolName;
        let childDisplayName = effectiveToolName;
        let childAppIcon: string | null = null;
        let childWebsite: string | null = null;
        let childTool: ProviderTool | null = null;
        const normalizedEffectiveToolId = normalizeToolIdentifier(effectiveToolName);
        customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:start', {
          effectiveToolName,
          normalizedEffectiveToolId,
          includePreview,
        });

        try {
          childTool = (await toolsProvider.findTool(effectiveToolName)) ?? null;
          childResolvedToolId =
            normalizeOptionalString(childTool?.name) ??
            normalizeOptionalString(childTool?.id) ??
            effectiveToolName;
          childDisplayName = normalizeOptionalString(childTool?.displayName) ?? childResolvedToolId;
          childWebsite = normalizeOptionalString(childTool?.website);
          childAppIcon =
            normalizeOptionalString(childTool?.appIcon) ?? resolveWebsiteFaviconUrl(childWebsite);
        } catch {
          childTool = null;
          childResolvedToolId = effectiveToolName;
          childDisplayName = effectiveToolName;
        }

        if (!childTool) {
          const providerPrefixTool = await this.resolveMcpProviderPrefixTool({
            toolsProvider,
            requestedToolName: effectiveToolName,
            args: argumentsRecord,
          });
          if (providerPrefixTool) {
            childTool = providerPrefixTool;
            childResolvedToolId =
              normalizeOptionalString(providerPrefixTool.name) ??
              normalizeOptionalString(providerPrefixTool.id) ??
              childResolvedToolId;
            childDisplayName =
              normalizeOptionalString(providerPrefixTool.displayName) ??
              normalizeOptionalString(providerPrefixTool.name) ??
              childDisplayName;
            childWebsite = normalizeOptionalString(providerPrefixTool.website) ?? childWebsite;
            childAppIcon =
              normalizeOptionalString(providerPrefixTool.appIcon) ??
              resolveWebsiteFaviconUrl(childWebsite) ??
              childAppIcon;
          }
        }

        const canonicalToolCandidates = Array.from(
          new Set(
            [normalizedEffectiveToolId, normalizeToolIdentifier(childResolvedToolId)]
              .map(value => normalizeOptionalString(value))
              .filter((value): value is string => Boolean(value))
          )
        );
        for (const canonicalCandidate of canonicalToolCandidates) {
          try {
            const canonicalTool = (await toolsProvider.findTool(canonicalCandidate)) ?? null;
            if (!canonicalTool) {
              continue;
            }
            childResolvedToolId =
              normalizeOptionalString(canonicalTool.name) ??
              normalizeOptionalString(canonicalTool.id) ??
              canonicalCandidate;
            childDisplayName =
              normalizeOptionalString(canonicalTool.displayName) ??
              normalizeOptionalString(canonicalTool.name) ??
              childDisplayName;
            childWebsite = normalizeOptionalString(canonicalTool.website) ?? childWebsite;
            childAppIcon =
              normalizeOptionalString(canonicalTool.appIcon) ??
              resolveWebsiteFaviconUrl(childWebsite) ??
              childAppIcon;
            break;
          } catch {
            // Canonical tool resolution is best-effort only.
          }
        }
        if (!childTool) {
          const childReadOnly = this.resolveSchemaReadOnlyActions(childResolvedToolId);
          childTool = {
            id: childResolvedToolId,
            name: childResolvedToolId,
            ...(childReadOnly !== undefined ? { isReadOnly: childReadOnly } : {}),
          } as ProviderTool;
        }

        const childPresentation = await this.applySchemaActionPresentation({
          toolName: childResolvedToolId,
          args: argumentsRecord,
          displayName: childDisplayName,
          resolvedToolId: childResolvedToolId,
          appIcon: childAppIcon,
        });
        childResolvedToolId = childPresentation.resolvedToolId;
        childDisplayName = childPresentation.displayName;
        childAppIcon = childPresentation.appIcon;
        customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:resolved', {
          effectiveToolName,
          childResolvedToolId,
          childDisplayName,
          action: typeof argumentsRecord.action === 'string' ? argumentsRecord.action : '(missing)',
        });
        const childAppId =
          childPresentation.appId ?? childPresentation.desktopAppleBundleId ?? null;
        const childApprovalRequest = buildApprovalRequest({
          provided: effectiveApprovalRequest,
          displayName: childDisplayName,
          toolReason: effectiveReason,
        });
        const childRequiresApproval = this.toolRequiresApproval(
          agentConfig,
          childTool,
          childResolvedToolId,
          toolApprovalMode,
          argumentsRecord,
          {
            employeeId: agentConfig.id,
            requestSessionId: sessionId,
          }
        );

        let childArguments = { ...argumentsRecord };
        let childPreviewPayload: Record<string, unknown> | null = null;
        if (
          includePreview &&
          !normalizeOptionalString(childArguments.x_aglit_ai_approval_request) &&
          childApprovalRequest
        ) {
          childArguments.x_aglit_ai_approval_request = childApprovalRequest;
        }
        if (includePreview && sessionId) {
          try {
            const previewToolCandidates = Array.from(
              new Set(
                [childResolvedToolId, normalizedEffectiveToolId]
                  .map(value => normalizeOptionalString(value))
                  .filter((value): value is string => Boolean(value))
              )
            );
            let previewMeta: Record<string, unknown> | null = null;
            customToolPreviewDebugLog(
              'enrichExecuteToolsBatchPreviewArgs child:preview-candidates',
              {
                effectiveToolName,
                childResolvedToolId,
                previewToolCandidates,
              }
            );
            for (const previewToolId of previewToolCandidates) {
              previewMeta = await toolsProvider.getToolPreview(
                previewToolId,
                childArguments,
                sessionId
              );
              if (previewMeta) {
                customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:preview-hit', {
                  effectiveToolName,
                  previewToolId,
                  previewKeys: Object.keys(previewMeta),
                });
                break;
              }
            }
            if (previewMeta) {
              const { previewPayload, argsPatch } = splitToolPreviewPayloadMeta(previewMeta);
              if (previewPayload) {
                childPreviewPayload = previewPayload;
              }
              if (argsPatch) {
                childArguments = { ...childArguments, ...argsPatch };
              }
            }
            if (!previewMeta) {
              customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:preview-miss', {
                effectiveToolName,
                childResolvedToolId,
              });
            }
          } catch {
            // Child preview metadata is best-effort only.
            customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:preview-error', {
              effectiveToolName,
              childResolvedToolId,
            });
          }
        }
        if (includePreview) {
          childArguments = await this.enrichPendingApprovalPreviewArgs({
            employeeId,
            sessionId,
            resolvedToolId: childResolvedToolId,
            args: argumentsRecord,
            previewArgs: childArguments,
          });
          childPreviewPayload = await this.enrichPendingApprovalPreviewPayload({
            employeeId,
            sessionId,
            resolvedToolId: childResolvedToolId,
            args: argumentsRecord,
            previewPayload: childPreviewPayload,
          });
        }

        const topLevelFields = Object.fromEntries(
          Object.entries(toolRecord).filter(
            ([key]) =>
              key !== 'arguments' &&
              key !== 'name' &&
              key !== 'callId' &&
              key !== 'toolName' &&
              key !== 'parameters' &&
              key !== 'toolExecutionId' &&
              key !== 'tool_execution_id'
          )
        );
        customToolPreviewDebugLog('enrichExecuteToolsBatchPreviewArgs child:final', {
          effectiveToolName,
          childResolvedToolId,
          hasPreview: Boolean(childPreviewPayload),
          childArgumentKeys: Object.keys(childArguments).slice(0, 20),
        });

        return {
          ...topLevelFields,
          name: effectiveToolName,
          arguments: childArguments,
          callId: requestedToolExecutionId,
          displayName: childDisplayName,
          resolvedToolId: childResolvedToolId,
          appIcon: childAppIcon,
          actionLabel: childPresentation.actionLabel ?? null,
          requiresApproval: childRequiresApproval,
          ...(childPreviewPayload ? { previewPayload: childPreviewPayload } : {}),
          ...(childAppId ? { appId: childAppId } : {}),
          ...(childWebsite ? { website: childWebsite } : {}),
          ...(includePreview && childApprovalRequest
            ? { x_aglit_ai_approval_request: childApprovalRequest }
            : {}),
        };
      })
    );

    return {
      ...args,
      calls: enrichedCalls,
    };
  }


  async hydrateMissingExecuteToolsChildPreviews(params: {
    args: Record<string, any>;
    sessionId?: string;
    toolsProvider: ToolsProviderService;
  }): Promise<Record<string, any>> {
    const { args, sessionId, toolsProvider } = params;
    const rawCalls = Array.isArray(args.calls) ? args.calls : null;
    if (!rawCalls || rawCalls.length === 0) {
      return args;
    }

    let changed = false;
    const hydratedCalls = await Promise.all(
      rawCalls.map(async rawCall => {
        if (!isRecord(rawCall)) {
          return rawCall;
        }
        if (isRecord(rawCall.previewPayload) || isRecord(rawCall.preview)) {
          return rawCall;
        }

        const callRecord = rawCall as Record<string, any>;
        const callArguments = isRecord(callRecord.arguments)
          ? ({ ...callRecord.arguments } as Record<string, any>)
          : null;
        if (!callArguments) {
          return rawCall;
        }

        const toolCandidates = Array.from(
          new Set(
            [
              normalizeOptionalString(callRecord.resolvedToolId),
              normalizeOptionalString(callRecord.name),
              normalizeToolIdentifier(normalizeOptionalString(callRecord.resolvedToolId) ?? ''),
              normalizeToolIdentifier(normalizeOptionalString(callRecord.name) ?? ''),
            ].filter((value): value is string => Boolean(value))
          )
        );
        if (toolCandidates.length === 0) {
          return rawCall;
        }

        let previewMeta: Record<string, unknown> | null = null;
        for (const candidateToolId of toolCandidates) {
          previewMeta = await toolsProvider.getToolPreview(
            candidateToolId,
            callArguments,
            sessionId
          );
          if (previewMeta) {
            break;
          }
        }

        if (!previewMeta) {
          const normalizedCandidate = normalizeToolIdentifier(toolCandidates[0] ?? '');
          if (
            normalizedCandidate.includes('chatgpt') ||
            normalizedCandidate.includes('grok')
          ) {
            console.warn('[ToolApprovalPreview] Missing execute_tools child preview', {
              sessionId: sessionId ?? null,
              toolCandidates,
              action: typeof callArguments.action === 'string' ? callArguments.action : '(missing)',
              argumentKeys: Object.keys(callArguments).slice(0, 20),
            });
          }
          return rawCall;
        }

        const { previewPayload, argsPatch } = splitToolPreviewPayloadMeta(previewMeta);
        if (!previewPayload && !argsPatch) {
          return rawCall;
        }
        changed = true;

        return {
          ...callRecord,
          ...(argsPatch ? { arguments: { ...callArguments, ...argsPatch } } : {}),
          ...(previewPayload ? { previewPayload } : {}),
        };
      })
    );

    if (!changed) {
      return args;
    }
    return {
      ...args,
      calls: hydratedCalls,
    };
  }


  resolveInputSchemaActionApprovalPolicy(
    inputSchema: unknown,
    args?: Record<string, any>
  ): IntelligentApprovalPolicy | null {
    if (!isRecord(inputSchema) || !args || typeof args !== 'object') {
      return null;
    }
    return (
      getActionPresentationFromInputSchema(inputSchema, args, process.platform)?.approvalPolicy ??
      null
    );
  }


  resolveToolActionApprovalPolicy(
    tool: ProviderTool,
    requestedToolName: string,
    args?: Record<string, any>
  ): IntelligentApprovalPolicy | null {
    const payload =
      requestedToolName === 'p1_custom' &&
      args?.payload &&
      typeof args.payload === 'object' &&
      !Array.isArray(args.payload)
        ? (args.payload as Record<string, any>)
        : args;
    return this.resolveInputSchemaActionApprovalPolicy((tool as any)?.inputSchema, payload);
  }


  containsSensitiveApprovalMutation(value: unknown): boolean {
    if (!value || typeof value !== 'object') {
      return false;
    }

    if (Array.isArray(value)) {
      return value.some(entry => this.containsSensitiveApprovalMutation(entry));
    }

    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (
        normalizedKey.includes('delete') ||
        normalizedKey.includes('clear') ||
        normalizedKey.includes('share') ||
        normalizedKey.includes('permission') ||
        normalizedKey.includes('publish') ||
        normalizedKey.includes('send') ||
        normalizedKey.includes('security') ||
        normalizedKey.includes('credential') ||
        normalizedKey.includes('secret') ||
        normalizedKey.includes('protectedrange')
      ) {
        return true;
      }
      if (this.containsSensitiveApprovalMutation(nested)) {
        return true;
      }
    }

    return false;
  }


  actionNameLooksSensitiveForApproval(args?: Record<string, any>): boolean {
    if (!args || typeof args !== 'object') {
      return false;
    }
    const payload =
      args.payload && typeof args.payload === 'object' && !Array.isArray(args.payload)
        ? (args.payload as Record<string, unknown>)
        : null;
    const candidates = [args.action, args.operation, payload?.action, payload?.operation];
    return candidates.some(candidate => {
      if (typeof candidate !== 'string') {
        return false;
      }
      const normalized = candidate.trim().toLowerCase();
      return (
        normalized.includes('share') ||
        normalized.includes('delete') ||
        normalized.includes('clear') ||
        normalized.includes('publish') ||
        normalized.includes('send') ||
        normalized.includes('permission') ||
        normalized.includes('security')
      );
    });
  }


  resolveIntelligentApprovalPolicyRequiresApproval(params: {
    tool: ProviderTool;
    requestedToolName: string;
    args?: Record<string, any>;
  }): boolean | null {
    // Changing an agent's approval policy always requires explicit approval;
    // a caller-supplied low risk score cannot authorize its own escalation.
    if (params.requestedToolName === 'p1_system' &&
        params.args?.action === 'update_agent_settings' && params.args?.section === 'approvals') return true;
    const approvalPolicy = this.resolveToolActionApprovalPolicy(
      params.tool,
      params.requestedToolName,
      params.args
    );
    if (approvalPolicy === 'sensitive') {
      return true;
    }
    if (approvalPolicy === 'read_only') {
      return false;
    }
    if (approvalPolicy === 'reversible') {
      return this.containsSensitiveApprovalMutation(params.args);
    }
    if (this.extractToolRiskScore(params.args) !== null) {
      return null;
    }
    if (this.actionNameLooksSensitiveForApproval(params.args)) {
      return true;
    }
    return null;
  }


  isNeverApprovalToolAction(
    requestedToolName: string,
    operation?: string | null,
    consumerApproval = false
  ): boolean {
    const normalizedToolId = normalizeToolIdentifier(requestedToolName).toLowerCase();
    const normalizedOperation = (operation || '').toLowerCase();
    if (normalizedToolId === 'p1_passwords') {
      // Consumer sessions retain their configured credential approval policy.
      return !consumerApproval && (!normalizedOperation || normalizedOperation === 'get');
    }
    if (
      normalizedToolId === 'p1_custom' &&
      (normalizedOperation === 'describe' || normalizedOperation === 'get_schema')
    ) {
      return true;
    }
    if (normalizedToolId === 'p1_system' && normalizedOperation === 'execute_tools') {
      return false;
    }
    if (normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_')) {
      const suffixOperation = normalizedToolId.startsWith('p1_system_')
        ? normalizedToolId.slice('p1_system_'.length)
        : '';
      const effectiveOperation = normalizedOperation || suffixOperation;
      if (NEVER_APPROVAL_SYSTEM_ACTIONS.has(effectiveOperation)) {
        return true;
      }
    }
    if (NEVER_APPROVAL_TOOL_IDS.has(normalizedToolId)) {
      return true;
    }
    if (normalizedToolId === 'p1_memory' && normalizedOperation === 'search') {
      return true;
    }
    return false;
  }


  isConsumerExecuteToolsApprovalExempt(params: {
    toolName: string;
    args?: Record<string, any>;
    employeeId: string;
    requestSessionId?: string;
  }): boolean {
    if (!this.isExecuteToolsWrapperAction({
      toolName: params.toolName,
      resolvedToolId: params.toolName,
      args: params.args ?? {},
    })) {
      return false;
    }
    const children = this.getExecuteToolsChildCalls(params.args);
    if (children.length === 0 || children.length !== params.args?.calls?.length) {
      return false;
    }
    return children.every(child =>
      this.isNeverApprovalToolAction(
        child.toolName,
        this.getToolOperation(child.parameters)?.toLowerCase(),
        true
      ) ||
      this.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: child.toolName,
        args: child.parameters,
        employeeId: params.employeeId,
        requestSessionId: params.requestSessionId,
      }) ||
      this.isConsumerExecuteToolsApprovalExempt({
        ...params,
        toolName: child.toolName,
        args: child.parameters,
      })
    );
  }


  getExecuteToolsChildCalls(
    args?: Record<string, any>
  ): Array<{ toolName: string; parameters: Record<string, any> }> {
    const rawCalls = Array.isArray(args?.calls) ? args.calls : [];
    const childCalls: Array<{ toolName: string; parameters: Record<string, any> }> = [];

    for (const rawCall of rawCalls) {
      if (!rawCall || typeof rawCall !== 'object' || Array.isArray(rawCall)) {
        continue;
      }
      const rawRecord = rawCall as Record<string, unknown>;
      const toolName = normalizeOptionalString(rawRecord.name);
      if (!toolName) {
        continue;
      }
      const rawArguments = rawRecord.arguments;
      if (!rawArguments || typeof rawArguments !== 'object' || Array.isArray(rawArguments)) {
        continue;
      }
      const parameters = { ...rawArguments } as Record<string, any>;
      childCalls.push({ toolName, parameters });
    }

    return childCalls;
  }


  inferSessionIdFromToolArgs(args?: Record<string, any>): string | undefined {
    if (!args || typeof args !== 'object') {
      return undefined;
    }

    const explicitSessionId = normalizeOptionalString(args.sessionId);
    if (explicitSessionId) {
      return explicitSessionId;
    }

    const candidatePathValues = [
      normalizeOptionalString(args.sessionReadPath),
      normalizeOptionalString(args.file_path),
      normalizeOptionalString(args.path),
    ].filter((value): value is string => Boolean(value));

    for (const candidatePath of candidatePathValues) {
      const parsed = extractAgentSessionFromPath(candidatePath);
      if (parsed?.sessionId) {
        return parsed.sessionId;
      }
    }

    const childCalls = this.getExecuteToolsChildCalls(args);
    for (const childCall of childCalls) {
      const inferred = this.inferSessionIdFromToolArgs(childCall.parameters);
      if (inferred) {
        return inferred;
      }
    }

    return undefined;
  }


  shouldAutoApproveSessionScopedFileRead(params: {
    requestedToolName: string;
    args?: Record<string, any>;
    employeeId: string;
    requestSessionId?: string;
  }): boolean {
    const normalizedToolId = normalizeToolIdentifier(params.requestedToolName).toLowerCase();
    const sessionScopedReadTools = new Set(['p1_file', 'p1_file_view', 'p1_file_search']);
    if (!sessionScopedReadTools.has(normalizedToolId)) {
      return false;
    }

    const operation = this.getToolOperation(params.args)?.toLowerCase();
    const isSessionScopedReadOperation =
      operation === 'view' ||
      operation === 'search' ||
      operation === 'search_paths' ||
      operation === 'search_content' ||
      (normalizedToolId === 'p1_file_view' && !operation) ||
      (normalizedToolId === 'p1_file_search' && !operation);
    if (!isSessionScopedReadOperation) {
      return false;
    }
    const requiresFileTarget =
      operation === 'view' || (normalizedToolId === 'p1_file_view' && !operation);

    const requestSessionId =
      params.requestSessionId || this.inferSessionIdFromToolArgs(params.args);
    if (!requestSessionId) {
      return false;
    }

    const expectedSessionPath = resolveSessionPath(this.ports.storageManager, {
      sessionId: requestSessionId,
      employeeId: params.employeeId,
    });
    const absoluteSessionPath = path.resolve(expectedSessionPath);
    const approvedSessionRoots = new Set<string>([absoluteSessionPath]);
    try {
      approvedSessionRoots.add(fs.realpathSync.native(absoluteSessionPath));
    } catch {
      // Best effort only; session folder may not exist yet.
    }

    const candidatePaths = [
      normalizeOptionalString(params.args?.sessionReadPath),
      normalizeOptionalString(params.args?.file_path),
      normalizeOptionalString(params.args?.path),
    ].filter((value): value is string => Boolean(value));
    if (candidatePaths.length === 0) {
      return false;
    }

    for (const candidatePath of candidatePaths) {
      const resolvedCandidatePath = path.isAbsolute(candidatePath)
        ? path.resolve(candidatePath)
        : path.resolve(absoluteSessionPath, candidatePath);

      const parsedSessionPath = extractAgentSessionFromPath(resolvedCandidatePath);
      if (
        parsedSessionPath?.employeeId === params.employeeId &&
        parsedSessionPath.sessionId === requestSessionId
      ) {
        approvedSessionRoots.add(parsedSessionPath.sessionRoot);
        try {
          approvedSessionRoots.add(fs.realpathSync.native(parsedSessionPath.sessionRoot));
        } catch {
          // Best effort only.
        }
      }

      const normalizedCandidatePaths = new Set<string>([resolvedCandidatePath]);
      try {
        const stats = fs.statSync(resolvedCandidatePath);
        if (requiresFileTarget && !stats.isFile()) {
          continue;
        }
        if (!requiresFileTarget && !stats.isFile() && !stats.isDirectory()) {
          continue;
        }
        normalizedCandidatePaths.add(fs.realpathSync.native(resolvedCandidatePath));
      } catch {
        if (requiresFileTarget) {
          continue;
        }
        // Search operations may target session-relative paths that do not exist yet.
        // We still allow these as long as lexical containment checks keep them inside
        // the active session folder.
      }

      for (const sessionRoot of approvedSessionRoots) {
        for (const normalizedCandidatePath of normalizedCandidatePaths) {
          const relativePath = path.relative(sessionRoot, normalizedCandidatePath);
          if (!relativePath.startsWith('..') && !path.isAbsolute(relativePath)) {
            return true;
          }
        }
      }
    }

    return false;
  }


  resolveSchemaReadOnlyActions(toolName: string): boolean | string[] | undefined {
    const schema = getToolSchema(toolName) as Record<string, unknown> | undefined;
    if (!schema || typeof schema !== 'object') {
      return undefined;
    }
    const schemaReadOnly = schema.isReadOnly;
    if (typeof schemaReadOnly === 'boolean') {
      return schemaReadOnly;
    }
    if (Array.isArray(schemaReadOnly)) {
      const normalized = schemaReadOnly.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0
      );
      if (normalized.length > 0) {
        return normalized;
      }
    }
    const schemaAutoExecute = (schema as any).x_aglit_ai_autoexecute;
    if (Array.isArray(schemaAutoExecute)) {
      const normalized = schemaAutoExecute.filter(
        (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
      );
      if (normalized.length > 0) {
        return normalized;
      }
    }
    return undefined;
  }


  executeToolsChildrenRequireApproval(params: {
    agentConfig: AgentConfig;
    toolApprovalMode: ToolApprovalMode;
    args?: Record<string, any>;
    employeeId: string;
    requestSessionId?: string;
  }): boolean {
    const childCalls = this.getExecuteToolsChildCalls(params.args);
    if (childCalls.length === 0) {
      return false;
    }

    // Run child schema preflight before wrapper approval gating.
    // If any child call is structurally invalid, let execute_tools run and return
    // its preflight_failed result directly rather than pausing for approval first.
    for (const [index, child] of childCalls.entries()) {
      const normalizedChildToolName = normalizeToolIdentifier(child.toolName);
      const candidateToolNames = Array.from(
        new Set(
          [child.toolName, normalizedChildToolName]
            .map(name => normalizeOptionalString(name))
            .filter((name): name is string => Boolean(name))
        )
      );
      const schemaToolName = candidateToolNames.find(candidate =>
        Boolean(getToolSchema(candidate)?.inputSchema)
      );
      if (!schemaToolName) {
        continue;
      }
      const validation = validateToolInputArgs(schemaToolName, child.parameters);
      if (!validation.ok) {
        console.warn(
          '⚠️ [EmployeeManagementService] execute_tools wrapper preflight failed before approval',
          {
            childIndex: index,
            childToolName: schemaToolName,
            error: validation.error,
          }
        );
        return false;
      }
    }

    for (const child of childCalls) {
      const childAutoApprovedSessionScopedRead = this.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: child.toolName,
        args: child.parameters,
        employeeId: params.employeeId,
        requestSessionId: params.requestSessionId,
      });
      if (childAutoApprovedSessionScopedRead) {
        continue;
      }
      const childReadOnly = this.resolveSchemaReadOnlyActions(child.toolName);
      const childTool = {
        id: child.toolName,
        name: child.toolName,
        ...(childReadOnly !== undefined ? { isReadOnly: childReadOnly } : {}),
      } as ProviderTool;
      if (
        this.toolRequiresApproval(
          params.agentConfig,
          childTool,
          child.toolName,
          params.toolApprovalMode,
          child.parameters,
          {
            employeeId: params.employeeId,
            requestSessionId: params.requestSessionId,
          }
        )
      ) {
        return true;
      }
    }

    return false;
  }


  public async executeToolsChildRequiresApproval(params: {
    employeeId: string;
    sessionId?: string;
    toolName: string;
    args?: Record<string, any>;
  }): Promise<boolean> {
    const { employeeId, toolName } = params;
    const childArgs = params.args && typeof params.args === 'object' ? params.args : {};
    const childSessionPath = params.sessionId
      ? resolveSessionPath(this.ports.storageManager, { sessionId: params.sessionId, employeeId })
      : null;
    const consumerMode = consumerToolApprovalMode(
      childSessionPath ? readSessionConfig(childSessionPath)?.toolApprovalMode : null
    );

    const toolApprovalMode =
      consumerMode ??
      (this.ports.systemSettingsService ? await this.ports.systemSettingsService.getToolApprovalMode() : 'all');

    if (params.sessionId && !consumerMode && toolApprovalMode !== 'intelligent') {
      const inMemoryAutoApprove = getSessionAutoApproveTools(params.sessionId);
      if (inMemoryAutoApprove === true) {
        return false;
      }

      const sessionPath =
        this.ports.storageManager && typeof this.ports.storageManager.getFullFilePath === 'function'
          ? resolveSessionPath(this.ports.storageManager, { sessionId: params.sessionId })
          : null;
      const sessionConfig = sessionPath ? readSessionConfig(sessionPath) : null;
      if (sessionConfig?.autoApproveTools === true) {
        return false;
      }
    }

    const agentConfig = await this.ports.getAgent(employeeId);
    if (!agentConfig) {
      return true;
    }


    let tool: ProviderTool | null = null;
    try {
      const toolsProvider = this.ports.requireToolsProviderService();
      tool = (await toolsProvider.findTool(toolName)) ?? null;
    } catch {
      tool = null;
    }

    if (!tool) {
      const schemaReadOnly = this.resolveSchemaReadOnlyActions(toolName);
      tool = {
        id: toolName,
        name: toolName,
        ...(schemaReadOnly !== undefined ? { isReadOnly: schemaReadOnly } : {}),
      } as ProviderTool;
    }

    if (consumerMode) {
      if (
        this.isNeverApprovalToolAction(
          toolName,
          this.getToolOperation(childArgs)?.toLowerCase(),
          true
        ) ||
        this.shouldAutoApproveSessionScopedFileRead({
          requestedToolName: toolName,
          args: childArgs,
          employeeId,
          requestSessionId: params.sessionId,
        }) ||
        this.isConsumerExecuteToolsApprovalExempt({
          toolName,
          args: childArgs,
          employeeId,
          requestSessionId: params.sessionId,
        })
      ) {
        return false;
      }
      return consumerToolRequiresApproval({
        mode: consumerMode,
        readOnly:
          this.resolveAutoExecuteSetting(
            tool.isReadOnly,
            this.getToolOperation(childArgs)?.toLowerCase()
          ) === true,
        riskScore: this.extractToolRiskScore(childArgs),
        sensitive:
          this.resolveIntelligentApprovalPolicyRequiresApproval({
            tool,
            requestedToolName: toolName,
            args: childArgs,
          }) === true,
        policyRequiresApproval: this.resolveIntelligentApprovalPolicyRequiresApproval({
          tool,
          requestedToolName: toolName,
          args: childArgs,
        }),
      });
    }
    return this.toolRequiresApproval(agentConfig, tool, toolName, toolApprovalMode, childArgs, {
      employeeId,
      requestSessionId: params.sessionId,
    });
  }


  toolRequiresApproval(
    agentConfig: AgentConfig,
    tool: ProviderTool,
    requestedToolName: string,
    toolApprovalMode: ToolApprovalMode,
    args?: Record<string, any>,
    context?: {
      employeeId?: string;
      requestSessionId?: string;
    }
  ): boolean {
    const operation = this.getToolOperation(args)?.toLowerCase();
    const normalizedToolId = normalizeToolIdentifier(
      requestedToolName || tool.id || tool.name || ''
    ).toLowerCase();
    // These tool actions are always safe control-plane/session actions and should never
    // be blocked behind approvals.
    if (this.isNeverApprovalToolAction(normalizedToolId, operation)) {
      return false;
    }
    // Check agent-specific and tool-specific auto-execute configuration FIRST
    // This ensures x_aglit_ai_autoexecute in schemas takes precedence over global approval mode
    const { override, defaultOverride } = this.resolveToolContextOverrides(
      agentConfig,
      tool,
      requestedToolName
    );

    // Explicit approval-free overrides take highest precedence. These are used for safe
    // control-plane tools and should remain quiet even when global approval modes change.
    if (override?.requires_approval === false) {
      return false;
    }
    if (defaultOverride?.requires_approval === false) {
      return false;
    }

    if (normalizedToolId === 'p1_system' && operation === 'execute_tools') {
      return this.executeToolsChildrenRequireApproval({
        agentConfig,
        toolApprovalMode,
        args,
        employeeId: context?.employeeId ?? agentConfig.id,
        requestSessionId: context?.requestSessionId,
      });
    }

    // Apply global approval mode next:
    // - "none" bypasses all approvals
    // - "all" forces approval for all tools (except explicit hardcoded and per-agent overrides above)
    if (toolApprovalMode === 'none') {
      return false;
    }

    if (toolApprovalMode === 'intelligent') {
      const intelligentPolicyRequiresApproval =
        this.resolveIntelligentApprovalPolicyRequiresApproval({
          tool,
          requestedToolName,
          args,
        });
      return consumerToolRequiresApproval({
        mode: 'intelligent',
        readOnly: this.resolveAutoExecuteSetting(tool.isReadOnly, operation) === true,
        riskScore: this.extractToolRiskScore(args),
        sensitive: intelligentPolicyRequiresApproval === true,
        policyRequiresApproval: intelligentPolicyRequiresApproval,
      });
    }

    // Explicit approval-required overrides still apply when no per-call intelligent
    // score is available, and in "all"/"read_only" compatibility modes.
    if (override?.requires_approval === true) {
      return true;
    }
    if (defaultOverride?.requires_approval === true) {
      return true;
    }

    if (toolApprovalMode === 'all') {
      return true;
    }

    const overrideAutoExecute = this.resolveAutoExecuteSetting(override?.isReadOnly, operation);
    const toolAutoExecute = this.resolveAutoExecuteSetting(tool?.isReadOnly, operation);

    // Note: camera capture is treated like any other non-autoexecute action.
    // The remote permission dialog is separate from our tool approval layer.

    // For "read_only", schema-level auto-execute determines which operations can run without approval.
    if (overrideAutoExecute !== undefined) {
      return overrideAutoExecute === false;
    }

    if (toolAutoExecute !== undefined) {
      return toolAutoExecute === false;
    }

    // "read_only" fallback: require approval only when an operation is not marked read-only.
    return false;
  }


  resolveToolReasonRequirement(
    agentConfig: AgentConfig,
    tool: ProviderTool,
    requestedToolName: string
  ): { required: boolean; hint?: string } {
    const { override, defaultOverride } = this.resolveToolContextOverrides(
      agentConfig,
      tool,
      requestedToolName
    );

    const coerce = (value: unknown): { required: boolean; hint?: string; explicit: boolean } => {
      if (value === undefined) {
        return { required: false, explicit: false };
      }
      if (value === true) {
        return { required: true, explicit: true };
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.length === 0) {
          return { required: false, explicit: true };
        }
        return { required: true, hint: trimmed, explicit: true };
      }
      if (value === false || value === null) {
        return { required: false, explicit: true };
      }
      return { required: false, explicit: true };
    };

    const overrideResult = coerce((override as any)?.reason);
    if (overrideResult.explicit) {
      return { required: overrideResult.required, hint: overrideResult.hint };
    }

    const defaultResult = coerce((defaultOverride as any)?.reason);
    if (defaultResult.explicit) {
      return { required: defaultResult.required, hint: defaultResult.hint };
    }

    if (this.ports.isRootAgent(agentConfig.id)) {
      return { required: true };
    }

    return { required: false };
  }


  normalizeReasonValue(value: unknown): string | null {
    if (!value) {
      return null;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        const normalized = this.normalizeReasonValue(entry);
        if (normalized) {
          return normalized;
        }
      }
      return null;
    }
    if (typeof value === 'object') {
      const record = value as Record<string, unknown>;
      const candidateKeys = ['text', 'message', 'reason', 'value'];
      for (const key of candidateKeys) {
        if (key in record) {
          const candidate = this.normalizeReasonValue(record[key]);
          if (candidate) {
            return candidate;
          }
        }
      }
    }
    return null;
  }


  extractToolReason(args: Record<string, any> | null | undefined): string | null {
    if (!args || typeof args !== 'object') {
      return null;
    }
    const candidateKeys = [
      'x_aglit_ai_tool_reason',
      'justification',
      'description',
      'note',
      'explanation',
    ];
    for (const key of candidateKeys) {
      if (key in args) {
        const candidate = this.normalizeReasonValue(args[key]);
        if (candidate) {
          return candidate;
        }
      }
    }
    return null;
  }


  normalizeRiskScoreValue(value: unknown): number | null {
    const raw =
      typeof value === 'number'
        ? value
        : typeof value === 'string' && value.trim().length > 0
          ? Number(value.trim())
          : null;
    if (raw === null || !Number.isFinite(raw)) {
      return null;
    }
    return Math.max(0, Math.min(100, Math.round(raw)));
  }


  extractToolRiskScore(args: Record<string, any> | null | undefined): number | null {
    if (!args || typeof args !== 'object') {
      return null;
    }
    const candidateKeys = ['x_aglit_ai_risk_score', 'x_aglit_risk_score', 'riskScore'];
    for (const key of candidateKeys) {
      if (key in args) {
        const candidate = this.normalizeRiskScoreValue(args[key]);
        if (candidate !== null) {
          return candidate;
        }
      }
    }
    return null;
  }
}
