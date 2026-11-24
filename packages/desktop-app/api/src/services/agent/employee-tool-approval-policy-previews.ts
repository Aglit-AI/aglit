import * as crypto from 'crypto';
import * as fs from 'fs';
import type { ToolApprovalMode } from '@aglit-ai/types';
import { AgentConfig, AgentToolContext } from '@aglit-ai/types';
import path from 'path';
import { ProviderTool } from '../tool/tool-provider-types';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { getAppIconBase64 } from '../core/window/window-management-service';
import { ensureSessionReadLink, inferMimeTypeFromPath, persistFilePreviewAsset } from '../tool/first-party-providers/file/file-tool-service';
import { customToolPreviewDebugLog, normalizeToolIdentifier, normalizeOptionalString, resolveWebsiteFaviconUrl, isRecord, splitToolPreviewPayloadMeta, buildApprovalRequest } from './employee-tool-support';
import { getActionPresentationFromInputSchema, getSchemaActionPresentation } from './employee-tool-approval-policy-support';
import type { ToolActionPresentationOverride } from './employee-tool-approval-policy-support';
import type { EmployeeToolApprovalPolicy } from './employee-tool-approval-policy';

export type ApprovalPreviewMethodsContext = {
  applySchemaActionPresentation: EmployeeToolApprovalPolicy['applySchemaActionPresentation'];
  doesToolInputSchemaSupportAction: EmployeeToolApprovalPolicy['doesToolInputSchemaSupportAction'];
  enrichPendingApprovalPreviewArgs: EmployeeToolApprovalPolicy['enrichPendingApprovalPreviewArgs'];
  enrichPendingApprovalPreviewPayload: EmployeeToolApprovalPolicy['enrichPendingApprovalPreviewPayload'];
  getCustomToolActionPresentationFromSchema: EmployeeToolApprovalPolicy['getCustomToolActionPresentationFromSchema'];
  getToolOperation: EmployeeToolApprovalPolicy['getToolOperation'];
  ports: EmployeeToolApprovalPolicy['ports'];
  resolveMcpProviderPrefixTool: EmployeeToolApprovalPolicy['resolveMcpProviderPrefixTool'];
  resolveSchemaReadOnlyActions: EmployeeToolApprovalPolicy['resolveSchemaReadOnlyActions'];
  toolRequiresApproval: EmployeeToolApprovalPolicy['toolRequiresApproval'];
};

export const approvalPreviewMethods = {
  async getCustomToolActionPresentationFromSchema(this: ApprovalPreviewMethodsContext, params: {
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
  },

  async applySchemaActionPresentation(this: ApprovalPreviewMethodsContext, params: {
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
  },

  getToolOperation(this: ApprovalPreviewMethodsContext, args: Record<string, any> | undefined): string | undefined {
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
  },

  resolveToolContextOverrides(this: ApprovalPreviewMethodsContext, 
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
  },

  resolveAutoExecuteSetting(this: ApprovalPreviewMethodsContext, setting: unknown, operation?: string): boolean | undefined {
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
  },

  async enrichPendingApprovalPreviewArgs(this: ApprovalPreviewMethodsContext, params: {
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
  },

  async enrichPendingApprovalPreviewPayload(this: ApprovalPreviewMethodsContext, params: {
    employeeId: string;
    sessionId?: string;
    resolvedToolId: string;
    args: Record<string, any>;
    previewPayload: Record<string, unknown> | null;
  }): Promise<Record<string, unknown> | null> {
    return params.previewPayload;
  },

  isExecuteToolsWrapperAction(this: ApprovalPreviewMethodsContext, params: {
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
  },

  doesToolInputSchemaSupportAction(this: ApprovalPreviewMethodsContext, inputSchema: unknown, action: string | null): boolean {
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
  },

  async resolveMcpProviderPrefixTool(this: ApprovalPreviewMethodsContext, params: {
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
  },

  async enrichExecuteToolsBatchPreviewArgs(this: ApprovalPreviewMethodsContext, params: {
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
  },

  async hydrateMissingExecuteToolsChildPreviews(this: ApprovalPreviewMethodsContext, params: {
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
  },
};
