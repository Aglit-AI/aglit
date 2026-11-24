import * as fs from 'fs';
import type { ToolApprovalMode } from '@aglit-ai/types';
import { AgentConfig, getToolSchema } from '@aglit-ai/types';
import path from 'path';
import { readSessionConfig } from '../chat/chat-history-service';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { getSessionAutoApproveTools } from '../chat/chat-orchestrator-service';
import { ProviderTool } from '../tool/tool-provider-types';
import { validateToolInputArgs } from '../../utils/tool-input-validation';
import { consumerToolApprovalMode, consumerToolRequiresApproval } from '@aglit-ai/runtime-api/provider/approval-policy';
import { normalizeToolIdentifier, normalizeOptionalString, isRecord } from './employee-tool-support';
import { getActionPresentationFromInputSchema, NEVER_APPROVAL_SYSTEM_ACTIONS, NEVER_APPROVAL_TOOL_IDS, extractAgentSessionFromPath } from './employee-tool-approval-policy-support';
import type { IntelligentApprovalPolicy } from './employee-tool-approval-policy-support';
import type { EmployeeToolApprovalPolicy } from './employee-tool-approval-policy';

export type ApprovalDecisionMethodsContext = {
  actionNameLooksSensitiveForApproval: EmployeeToolApprovalPolicy['actionNameLooksSensitiveForApproval'];
  containsSensitiveApprovalMutation: EmployeeToolApprovalPolicy['containsSensitiveApprovalMutation'];
  executeToolsChildrenRequireApproval: EmployeeToolApprovalPolicy['executeToolsChildrenRequireApproval'];
  extractToolRiskScore: EmployeeToolApprovalPolicy['extractToolRiskScore'];
  getExecuteToolsChildCalls: EmployeeToolApprovalPolicy['getExecuteToolsChildCalls'];
  getToolOperation: EmployeeToolApprovalPolicy['getToolOperation'];
  inferSessionIdFromToolArgs: EmployeeToolApprovalPolicy['inferSessionIdFromToolArgs'];
  isConsumerExecuteToolsApprovalExempt: EmployeeToolApprovalPolicy['isConsumerExecuteToolsApprovalExempt'];
  isExecuteToolsWrapperAction: EmployeeToolApprovalPolicy['isExecuteToolsWrapperAction'];
  isNeverApprovalToolAction: EmployeeToolApprovalPolicy['isNeverApprovalToolAction'];
  ports: EmployeeToolApprovalPolicy['ports'];
  resolveAutoExecuteSetting: EmployeeToolApprovalPolicy['resolveAutoExecuteSetting'];
  resolveInputSchemaActionApprovalPolicy: EmployeeToolApprovalPolicy['resolveInputSchemaActionApprovalPolicy'];
  resolveIntelligentApprovalPolicyRequiresApproval: EmployeeToolApprovalPolicy['resolveIntelligentApprovalPolicyRequiresApproval'];
  resolveSchemaReadOnlyActions: EmployeeToolApprovalPolicy['resolveSchemaReadOnlyActions'];
  resolveToolActionApprovalPolicy: EmployeeToolApprovalPolicy['resolveToolActionApprovalPolicy'];
  resolveToolContextOverrides: EmployeeToolApprovalPolicy['resolveToolContextOverrides'];
  shouldAutoApproveSessionScopedFileRead: EmployeeToolApprovalPolicy['shouldAutoApproveSessionScopedFileRead'];
  toolRequiresApproval: EmployeeToolApprovalPolicy['toolRequiresApproval'];
};

export const approvalDecisionMethods = {
  resolveInputSchemaActionApprovalPolicy(this: ApprovalDecisionMethodsContext, 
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
  },

  resolveToolActionApprovalPolicy(this: ApprovalDecisionMethodsContext, 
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
  },

  containsSensitiveApprovalMutation(this: ApprovalDecisionMethodsContext, value: unknown): boolean {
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
  },

  actionNameLooksSensitiveForApproval(this: ApprovalDecisionMethodsContext, args?: Record<string, any>): boolean {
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
  },

  resolveIntelligentApprovalPolicyRequiresApproval(this: ApprovalDecisionMethodsContext, params: {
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
  },

  isNeverApprovalToolAction(this: ApprovalDecisionMethodsContext, 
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
  },

  isConsumerExecuteToolsApprovalExempt(this: ApprovalDecisionMethodsContext, params: {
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
  },

  getExecuteToolsChildCalls(this: ApprovalDecisionMethodsContext, 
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
  },

  inferSessionIdFromToolArgs(this: ApprovalDecisionMethodsContext, args?: Record<string, any>): string | undefined {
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
  },

  shouldAutoApproveSessionScopedFileRead(this: ApprovalDecisionMethodsContext, params: {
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
  },

  resolveSchemaReadOnlyActions(this: ApprovalDecisionMethodsContext, toolName: string): boolean | string[] | undefined {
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
  },

  executeToolsChildrenRequireApproval(this: ApprovalDecisionMethodsContext, params: {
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
  },

  async executeToolsChildRequiresApproval(this: ApprovalDecisionMethodsContext, params: {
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
  },

  toolRequiresApproval(this: ApprovalDecisionMethodsContext, 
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
  },
};
