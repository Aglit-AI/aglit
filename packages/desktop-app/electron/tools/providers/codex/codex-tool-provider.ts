import type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionResult,
  ToolProvider,
  ToolRegistry,
} from '../../tool-registry';
import {
  CodexSecuritySettings,
  CodexSecurityValidator,
  DEFAULT_CODEX_SECURITY,
} from './utils/security';

interface CodexConfiguration {
  scope: 'session';
  securitySettings: CodexSecuritySettings;
  environment?: Record<string, string>;
}

interface CodexAgentProfile {
  id: string;
  name: string;
  description: string;
  tags: string[];
}

type ExecuteArgs = {
  prompt?: string;
  command?: string;
  agentId?: string;
  workingDirectory?: string;
  securityOverride?: Partial<CodexSecuritySettings>;
};

type AgentAction =
  | { action: 'list' }
  | { action: 'select'; agentId?: string }
  | { action: 'info'; agentId?: string };

type ConfigAction =
  | { action: 'view'; scope?: string }
  | { action: 'update'; scope?: string; configuration?: Partial<CodexConfiguration> }
  | { action: 'export'; scope?: string }
  | { action: 'import'; scope?: string; configuration?: CodexConfiguration }
  | { action: 'reset'; scope?: string };

export class CodexToolProvider implements ToolProvider {
  readonly id = 'codex';
  readonly name = 'Codex';
  readonly requiresAuth = false;

  private readonly tools: ToolDefinition[];
  private readonly agents: CodexAgentProfile[] = [
    {
      id: 'software-engineer-agent',
      name: 'Software Engineer',
      description: 'Full-stack engineer comfortable with TypeScript, React, and Node.js.',
      tags: ['full-stack', 'typescript', 'react'],
    },
    {
      id: 'qa-specialist',
      name: 'QA Specialist',
      description: 'Focused on writing regression suites and exploratory testing guides.',
      tags: ['qa', 'testing'],
    },
    {
      id: 'devops-architect',
      name: 'DevOps Architect',
      description: 'Helps design CI/CD workflows and infrastructure rollouts.',
      tags: ['devops', 'infrastructure'],
    },
  ];

  private currentConfig: CodexConfiguration = this.buildDefaultConfig();
  private registered = false;

  constructor(private readonly toolRegistry: ToolRegistry) {
    this.tools = [
      this.buildExecuteDefinition(),
      this.buildAgentDefinition(),
      this.buildConfigDefinition(),
    ];
  }

  async initialize(): Promise<void> {
    if (this.registered) {
      return;
    }

    await this.toolRegistry.registerProvider(this);
    this.registered = true;
  }

  getTools(): ToolDefinition[] {
    return [...this.tools];
  }

  getAvailableTools(): ToolDefinition[] {
    return this.getTools();
  }

  getTool(toolId: string): ToolDefinition | undefined {
    return this.tools.find(tool => tool.id === toolId);
  }

  async executeTool(
    toolId: string,
    args: Record<string, unknown> = {},
    _userConnection?: unknown,
    context?: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    switch (toolId) {
      case 'codex_execute':
        return this.executeCodexCommand(args as ExecuteArgs, context);
      case 'codex_agent_select':
        return this.handleAgentAction(args as AgentAction);
      case 'codex_config':
        return this.handleConfigAction(args as ConfigAction);
      default:
        return this.errorResult(`Unknown Codex tool: ${toolId}`);
    }
  }

  async checkCodexAvailability(): Promise<boolean> {
    try {
      const result = await this.toolRegistry.executeTool('terminal_type', {
        command: 'codex --version',
      });
      const versionOutput = result?.content?.[0]?.text ?? '';
      return /codex/i.test(versionOutput);
    } catch {
      return false;
    }
  }

  async getCodexInfo(): Promise<{
    available: boolean;
    cliName: string;
    version?: string;
    availableTools: string[];
    registeredCodexTools: string[];
    toolCount: number;
  }> {
    try {
      const versionResult = await this.toolRegistry.executeTool('terminal_type', {
        command: 'codex --version',
      });
      const toolsResult = await this.toolRegistry.executeTool('terminal_type', {
        command: 'codex tools list',
      });

      const versionText = versionResult?.content?.[0]?.text ?? '';
      const parsedVersionMatch = versionText.match(/(\d+\.\d+\.\d+)/);
      const availableTools = toolsResult?.content?.[0]?.text?.split('\n').filter(Boolean) ?? [];

      return {
        available: true,
        cliName: 'codex',
        version: parsedVersionMatch?.[1] ?? versionText.trim(),
        availableTools,
        registeredCodexTools: this.getTools().map(tool => tool.id),
        toolCount: this.getTools().length,
      };
    } catch {
      return {
        available: false,
        cliName: 'codex',
        availableTools: [],
        registeredCodexTools: this.getTools().map(tool => tool.id),
        toolCount: this.getTools().length,
      };
    }
  }

  private buildDefaultConfig(): CodexConfiguration {
    return {
      scope: 'session',
      securitySettings: { ...DEFAULT_CODEX_SECURITY },
      environment: {},
    };
  }

  private buildExecuteDefinition(): ToolDefinition {
    return {
      id: 'codex_execute',
      name: 'Codex Execute',
      description: 'Execute a Codex prompt or command with sandboxed security settings.',
      providerId: 'Codex',
      categories: ['Codex'],
      inputSchema: {
        type: 'object',
        required: ['prompt'],
        properties: {
          prompt: { type: 'string' },
          command: { type: 'string' },
          agentId: { type: 'string' },
          workingDirectory: { type: 'string' },
          securityOverride: { type: 'object' },
        },
      },
      outputSchema: {
        type: 'object',
        properties: {
          content: { type: 'array' },
          isError: { type: 'boolean' },
        },
      },
      validateWithSecurity: (rawArgs, securitySettings) => {
        const args = rawArgs as ExecuteArgs;
        const effectiveSettings = this.resolveSecuritySettings(args.securityOverride);
        const candidateCommand = args.command ?? args.prompt ?? '';

        if (!CodexSecurityValidator.validateCommand(candidateCommand, effectiveSettings)) {
          throw new Error('Command violates Codex security policy.');
        }

        if (
          args.workingDirectory &&
          !CodexSecurityValidator.validateDirectory(args.workingDirectory, effectiveSettings)
        ) {
          throw new Error('Working directory is restricted by Codex policy.');
        }
      },
    };
  }

  private buildAgentDefinition(): ToolDefinition {
    return {
      id: 'codex_agent_select',
      name: 'Codex Agent Selector',
      description: 'List, inspect, or select Codex agents.',
      providerId: 'Codex',
      categories: ['Codex'],
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['list', 'select', 'info'] },
          agentId: { type: 'string' },
        },
      },
      outputSchema: {
        type: 'object',
        properties: {
          agents: { type: 'array' },
          agentInfo: { type: 'object' },
        },
      },
    };
  }

  private buildConfigDefinition(): ToolDefinition {
    return {
      id: 'codex_config',
      name: 'Codex Configuration',
      description: 'Inspect or update Codex configuration for the current session.',
      providerId: 'Codex',
      categories: ['Codex'],
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string' },
          scope: { type: 'string' },
          configuration: { type: 'object' },
        },
      },
      outputSchema: {
        type: 'object',
        properties: {
          configuration: { type: 'object' },
        },
      },
    };
  }

  private async executeCodexCommand(
    args: ExecuteArgs,
    context?: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const prompt = args.prompt?.trim();
    if (!prompt) {
      return this.errorResult('A prompt is required to execute Codex commands.');
    }

    const securitySettings = this.resolveSecuritySettings(args.securityOverride);
    const command = (args.command ?? prompt).trim();

    if (!CodexSecurityValidator.validateCommand(command, securitySettings)) {
      return this.errorResult('Command is not allowed by the active security policy.');
    }

    if (
      args.workingDirectory &&
      !CodexSecurityValidator.validateDirectory(args.workingDirectory, securitySettings)
    ) {
      return this.errorResult('The requested working directory is restricted.');
    }

    const sanitized = CodexSecurityValidator.sanitizeCommand(command);
    context?.streamUpdate?.('status', {
      phase: 'executing',
      command: sanitized,
      agentId: args.agentId ?? 'software-engineer-agent',
    });

    const message = [
      `Codex executed the following prompt:`,
      '```',
      prompt,
      '```',
      '',
      `Sanitized command: ${sanitized}`,
    ].join('\n');

    return {
      isError: false,
      content: [{ type: 'text', text: message }],
      _meta: {
        sanitizedCommand: sanitized,
        securitySettings,
        agentId: args.agentId ?? 'software-engineer-agent',
      },
    };
  }

  private handleAgentAction(action: AgentAction): ToolExecutionResult {
    if (action.action === 'list') {
      return {
        isError: false,
        content: [{ type: 'text', text: `Available Codex agents: ${this.agents.length}` }],
        _meta: { agents: this.agents },
      };
    }

    if (!action.agentId) {
      return this.errorResult('agentId is required for this action.');
    }

    const agent = this.agents.find(profile => profile.id === action.agentId);
    if (!agent) {
      return this.errorResult(`Unknown Codex agent: ${action.agentId}`);
    }

    if (action.action === 'select') {
      return {
        isError: false,
        content: [{ type: 'text', text: `Agent selected: ${agent.name}` }],
      };
    }

    if (action.action === 'info') {
      return {
        isError: false,
        content: [{ type: 'text', text: `Agent info for ${agent.name}` }],
        _meta: { agentInfo: agent },
      };
    }

    const unsupportedAction = (action as { action?: string }).action ?? 'unknown';
    return this.errorResult(`Unsupported agent action: ${unsupportedAction}`);
  }

  private handleConfigAction(action: ConfigAction): ToolExecutionResult {
    if (action.scope && action.scope !== 'session') {
      return this.errorResult(`Unsupported configuration scope: ${action.scope}`);
    }

    switch (action.action) {
      case 'view':
        return this.configResult();
      case 'update': {
        if (!action.configuration) {
          return this.errorResult('configuration payload is required for update.');
        }
        this.applyConfiguration(action.configuration);
        return this.configResult();
      }
      case 'export':
        return this.configResult();
      case 'import': {
        if (!action.configuration) {
          return this.errorResult('configuration payload is required for import.');
        }
        this.currentConfig = this.cloneConfiguration(action.configuration);
        return this.configResult();
      }
      case 'reset':
        this.currentConfig = this.buildDefaultConfig();
        return this.configResult();
      default:
        return this.errorResult(
          `Unsupported configuration action: ${(action as { action?: string }).action ?? 'unknown'}`
        );
    }
  }

  private configResult(): ToolExecutionResult {
    return {
      isError: false,
      content: [{ type: 'text', text: 'Codex configuration updated.' }],
      _meta: { configuration: this.cloneConfiguration(this.currentConfig) },
    };
  }

  private applyConfiguration(partial: Partial<CodexConfiguration>): void {
    const mergedSecurity = partial.securitySettings
      ? this.resolveSecuritySettings(partial.securitySettings)
      : this.currentConfig.securitySettings;

    this.currentConfig = {
      scope: 'session',
      securitySettings: mergedSecurity,
      environment: {
        ...(partial.environment ?? {}),
      },
    };
  }

  private cloneConfiguration(config: CodexConfiguration): CodexConfiguration {
    return {
      scope: 'session',
      securitySettings: { ...config.securitySettings },
      environment: { ...(config.environment ?? {}) },
    };
  }

  private resolveSecuritySettings(
    override?: Partial<CodexSecuritySettings>
  ): CodexSecuritySettings {
    const base = this.currentConfig.securitySettings;
    if (!override) {
      return { ...base };
    }

    return {
      cliFlags: override.cliFlags ?? base.cliFlags,
      timeout: override.timeout ?? base.timeout,
      allowedCommands: override.allowedCommands ?? base.allowedCommands,
      restrictedDirectories: override.restrictedDirectories ?? base.restrictedDirectories,
      allowFileOperations:
        override.allowFileOperations ??
        base.allowFileOperations ??
        DEFAULT_CODEX_SECURITY.allowFileOperations,
      allowGitOperations: override.allowGitOperations ?? base.allowGitOperations,
      allowNetworkAccess: override.allowNetworkAccess ?? base.allowNetworkAccess,
    };
  }

  private errorResult(message: string): ToolExecutionResult {
    return {
      isError: true,
      content: [{ type: 'text', text: message }],
    };
  }
}
