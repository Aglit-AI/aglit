import type { ToolApprovalMode } from '@aglit-ai/types';
import { AgentConfig, AgentToolContext } from '@aglit-ai/types';
import { ProviderTool } from '../tool/tool-provider-types';
import { ToolsProviderService } from '../tool/tools-provider-service';
import type { EmployeeToolApprovalPolicyPorts, ToolActionPresentationOverride, IntelligentApprovalPolicy } from './employee-tool-approval-policy-support';
import { approvalPreviewMethods, type ApprovalPreviewMethodsContext } from './employee-tool-approval-policy-previews';
import { approvalDecisionMethods, type ApprovalDecisionMethodsContext } from './employee-tool-approval-policy-decisions';

/** Applies generated tool presentation, preview and approval policy. */
export class EmployeeToolApprovalPolicy {

  constructor(private readonly ports: EmployeeToolApprovalPolicyPorts) {}


  async getCustomToolActionPresentationFromSchema(params: {
    normalizedToolName: string;
    args: Record<string, any>;
  }): Promise<ToolActionPresentationOverride | null> {
    return approvalPreviewMethods.getCustomToolActionPresentationFromSchema.call(this as unknown as ApprovalPreviewMethodsContext, params);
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
    return approvalPreviewMethods.applySchemaActionPresentation.call(this as unknown as ApprovalPreviewMethodsContext, params);
  }


  getToolOperation(args: Record<string, any> | undefined): string | undefined {
    return approvalPreviewMethods.getToolOperation.call(this as unknown as ApprovalPreviewMethodsContext, args);
  }


  resolveToolContextOverrides(
    agentConfig: AgentConfig,
    tool: ProviderTool,
    requestedToolName: string
  ): {
    override: AgentToolContext | undefined;
    defaultOverride: AgentToolContext | undefined;
  } {
    return approvalPreviewMethods.resolveToolContextOverrides.call(this as unknown as ApprovalPreviewMethodsContext, agentConfig, tool, requestedToolName);
  }


  resolveAutoExecuteSetting(setting: unknown, operation?: string): boolean | undefined {
    return approvalPreviewMethods.resolveAutoExecuteSetting.call(this as unknown as ApprovalPreviewMethodsContext, setting, operation);
  }


  async enrichPendingApprovalPreviewArgs(params: {
    employeeId: string;
    sessionId?: string;
    resolvedToolId: string;
    args: Record<string, any>;
    previewArgs: Record<string, any>;
  }): Promise<Record<string, any>> {
    return approvalPreviewMethods.enrichPendingApprovalPreviewArgs.call(this as unknown as ApprovalPreviewMethodsContext, params);
  }


  async enrichPendingApprovalPreviewPayload(params: {
    employeeId: string;
    sessionId?: string;
    resolvedToolId: string;
    args: Record<string, any>;
    previewPayload: Record<string, unknown> | null;
  }): Promise<Record<string, unknown> | null> {
    return approvalPreviewMethods.enrichPendingApprovalPreviewPayload.call(this as unknown as ApprovalPreviewMethodsContext, params);
  }


  isExecuteToolsWrapperAction(params: {
    toolName?: string | null;
    resolvedToolId?: string | null;
    args?: Record<string, any>;
  }): boolean {
    return approvalPreviewMethods.isExecuteToolsWrapperAction.call(this as unknown as ApprovalPreviewMethodsContext, params);
  }


  doesToolInputSchemaSupportAction(inputSchema: unknown, action: string | null): boolean {
    return approvalPreviewMethods.doesToolInputSchemaSupportAction.call(this as unknown as ApprovalPreviewMethodsContext, inputSchema, action);
  }


  async resolveMcpProviderPrefixTool(params: {
    toolsProvider: ToolsProviderService;
    requestedToolName: string;
    args?: Record<string, any>;
  }): Promise<ProviderTool | null> {
    return approvalPreviewMethods.resolveMcpProviderPrefixTool.call(this as unknown as ApprovalPreviewMethodsContext, params);
  }


  async enrichExecuteToolsBatchPreviewArgs(params: {
    employeeId: string;
    sessionId?: string;
    agentConfig: AgentConfig;
    toolApprovalMode: ToolApprovalMode;
    args: Record<string, any>;
    includePreview?: boolean;
  }): Promise<Record<string, any>> {
    return approvalPreviewMethods.enrichExecuteToolsBatchPreviewArgs.call(this as unknown as ApprovalPreviewMethodsContext, params);
  }


  async hydrateMissingExecuteToolsChildPreviews(params: {
    args: Record<string, any>;
    sessionId?: string;
    toolsProvider: ToolsProviderService;
  }): Promise<Record<string, any>> {
    return approvalPreviewMethods.hydrateMissingExecuteToolsChildPreviews.call(this as unknown as ApprovalPreviewMethodsContext, params);
  }


  resolveInputSchemaActionApprovalPolicy(
    inputSchema: unknown,
    args?: Record<string, any>
  ): IntelligentApprovalPolicy | null {
    return approvalDecisionMethods.resolveInputSchemaActionApprovalPolicy.call(this as unknown as ApprovalDecisionMethodsContext, inputSchema, args);
  }


  resolveToolActionApprovalPolicy(
    tool: ProviderTool,
    requestedToolName: string,
    args?: Record<string, any>
  ): IntelligentApprovalPolicy | null {
    return approvalDecisionMethods.resolveToolActionApprovalPolicy.call(this as unknown as ApprovalDecisionMethodsContext, tool, requestedToolName, args);
  }


  containsSensitiveApprovalMutation(value: unknown): boolean {
    return approvalDecisionMethods.containsSensitiveApprovalMutation.call(this as unknown as ApprovalDecisionMethodsContext, value);
  }


  actionNameLooksSensitiveForApproval(args?: Record<string, any>): boolean {
    return approvalDecisionMethods.actionNameLooksSensitiveForApproval.call(this as unknown as ApprovalDecisionMethodsContext, args);
  }


  resolveIntelligentApprovalPolicyRequiresApproval(params: {
    tool: ProviderTool;
    requestedToolName: string;
    args?: Record<string, any>;
  }): boolean | null {
    return approvalDecisionMethods.resolveIntelligentApprovalPolicyRequiresApproval.call(this as unknown as ApprovalDecisionMethodsContext, params);
  }


  isNeverApprovalToolAction(
    requestedToolName: string,
    operation?: string | null,
    consumerApproval = false
  ): boolean {
    return approvalDecisionMethods.isNeverApprovalToolAction.call(this as unknown as ApprovalDecisionMethodsContext, requestedToolName, operation, consumerApproval);
  }


  isConsumerExecuteToolsApprovalExempt(params: {
    toolName: string;
    args?: Record<string, any>;
    employeeId: string;
    requestSessionId?: string;
  }): boolean {
    return approvalDecisionMethods.isConsumerExecuteToolsApprovalExempt.call(this as unknown as ApprovalDecisionMethodsContext, params);
  }


  getExecuteToolsChildCalls(
    args?: Record<string, any>
  ): Array<{ toolName: string; parameters: Record<string, any> }> {
    return approvalDecisionMethods.getExecuteToolsChildCalls.call(this as unknown as ApprovalDecisionMethodsContext, args);
  }


  inferSessionIdFromToolArgs(args?: Record<string, any>): string | undefined {
    return approvalDecisionMethods.inferSessionIdFromToolArgs.call(this as unknown as ApprovalDecisionMethodsContext, args);
  }


  shouldAutoApproveSessionScopedFileRead(params: {
    requestedToolName: string;
    args?: Record<string, any>;
    employeeId: string;
    requestSessionId?: string;
  }): boolean {
    return approvalDecisionMethods.shouldAutoApproveSessionScopedFileRead.call(this as unknown as ApprovalDecisionMethodsContext, params);
  }


  resolveSchemaReadOnlyActions(toolName: string): boolean | string[] | undefined {
    return approvalDecisionMethods.resolveSchemaReadOnlyActions.call(this as unknown as ApprovalDecisionMethodsContext, toolName);
  }


  executeToolsChildrenRequireApproval(params: {
    agentConfig: AgentConfig;
    toolApprovalMode: ToolApprovalMode;
    args?: Record<string, any>;
    employeeId: string;
    requestSessionId?: string;
  }): boolean {
    return approvalDecisionMethods.executeToolsChildrenRequireApproval.call(this as unknown as ApprovalDecisionMethodsContext, params);
  }


  public async executeToolsChildRequiresApproval(params: {
    employeeId: string;
    sessionId?: string;
    toolName: string;
    args?: Record<string, any>;
  }): Promise<boolean> {
    return approvalDecisionMethods.executeToolsChildRequiresApproval.call(this as unknown as ApprovalDecisionMethodsContext, params);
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
    return approvalDecisionMethods.toolRequiresApproval.call(this as unknown as ApprovalDecisionMethodsContext, agentConfig, tool, requestedToolName, toolApprovalMode, args, context);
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
