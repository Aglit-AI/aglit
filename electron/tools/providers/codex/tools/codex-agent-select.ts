import { BaseCodexTool, CodexAgentConfig } from '../base-codex-tool.js';
import { CallToolResult } from '../../../../../shared/types/api.js';
import { ToolExecutionContext } from '../../../tool-registry.js';
import { SECURITY_PRESETS, SecurityPreset } from '../utils/security.js';

export class CodexAgentSelectTool extends BaseCodexTool {
  private availableAgents: Map<string, CodexAgentConfig> = new Map();

  constructor() {
    super();
    this.initializeDefaultAgents();
  }

  get id(): string {
    return 'codex_agent_select';
  }

  get name(): string {
    return 'Codex Agent Select';
  }

  get description(): string {
    return 'Select and configure a Codex agent for development tasks. View available agents and their capabilities.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'select', 'info'],
          description: 'Action to perform: list all agents, select an agent, or get agent info'
        },
        agentId: {
          type: 'string',
          description: 'Agent ID to select or get info about (required for select/info actions)'
        },
        configure: {
          type: 'object',
          description: 'Configuration overrides for the selected agent',
          properties: {
            securityPreset: {
              type: 'string',
              enum: ['default', 'webdev', 'restricted'],
              description: 'Security preset to apply'
            },
            customSecurity: {
              type: 'object',
              description: 'Custom security settings',
              properties: {
                allowedCommands: {
                  type: 'array',
                  items: { type: 'string' }
                },
                timeout: { type: 'number' },
                allowFileOperations: { type: 'boolean' },
                allowGitOperations: { type: 'boolean' },
                allowNetworkAccess: { type: 'boolean' }
              }
            }
          }
        }
      },
      required: ['action']
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        action: { type: 'string', description: 'The action performed' },
        agents: {
          type: 'array',
          description: 'List of available agents (for list action)',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              description: { type: 'string' },
              securityLevel: { type: 'string' }
            }
          }
        },
        selectedAgent: {
          type: 'object',
          description: 'Selected agent configuration (for select action)',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
            securitySettings: { type: 'object' }
          }
        },
        agentInfo: {
          type: 'object',
          description: 'Detailed agent information (for info action)'
        }
      }
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext,
    agentConfig?: CodexAgentConfig
  ): Promise<CallToolResult> {
    try {
      const { action, agentId, configure } = args;

      switch (action) {
        case 'list':
          return this.listAgents();

        case 'select':
          if (!agentId) {
            return this.createErrorResult('agentId is required for select action', 'codex_agent_select');
          }
          return this.selectAgent(agentId, configure, context);

        case 'info':
          if (!agentId) {
            return this.createErrorResult('agentId is required for info action', 'codex_agent_select');
          }
          return this.getAgentInfo(agentId);

        default:
          return this.createErrorResult(`Unknown action: ${action}`, 'codex_agent_select');
      }

    } catch (error) {
      console.error('❌ [CODEX-AGENT-SELECT] Error:', error);
      return this.createErrorResult(
        `Failed to execute agent selection: ${error instanceof Error ? error.message : String(error)}`,
        'codex_agent_select'
      );
    }
  }

  private listAgents(): CallToolResult {
    const agentList = Array.from(this.availableAgents.values()).map(agent => ({
      id: agent.id,
      name: agent.name,
      description: agent.description,
      securityLevel: this.getSecurityLevel(agent.securitySettings),
      allowedCommands: agent.securitySettings.allowedCommands.slice(0, 5), // Show first 5
      timeout: agent.securitySettings.timeout
    }));

    const output = `**Available Codex Agents:**

${agentList.map(agent => `
**${agent.name}** (\`${agent.id}\`)
- **Description:** ${agent.description}
- **Security Level:** ${agent.securityLevel}
- **Sample Commands:** ${agent.allowedCommands.join(', ')}${agent.allowedCommands.length > 5 ? '...' : ''}
- **Timeout:** ${agent.timeout ? `${agent.timeout}s` : 'No limit'}
`).join('\n')}

Use \`codex_agent_select\` with action "select" to choose an agent, or "info" for detailed information.`;

    return this.createSuccessResult(output, 'codex_agent_select', {
      action: 'list',
      agents: agentList
    });
  }

  private selectAgent(
    agentId: string,
    configure?: Record<string, any>,
    context?: ToolExecutionContext
  ): CallToolResult {
    const agent = this.availableAgents.get(agentId);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`, 'codex_agent_select');
    }

    // Create a copy to avoid modifying the original
    const selectedAgent: CodexAgentConfig = JSON.parse(JSON.stringify(agent));

    // Apply configuration if provided
    if (configure) {
      this.applyConfiguration(selectedAgent, configure);
    }

    // Store in context for future use
    if (context) {
      context.selectedCodexAgent = selectedAgent;
    }

    const output = `**Selected Codex Agent: ${selectedAgent.name}**

**Agent ID:** \`${selectedAgent.id}\`
**Description:** ${selectedAgent.description}
**Model:** ${selectedAgent.model}

**Security Configuration:**
- **Allowed Commands:** ${selectedAgent.securitySettings.allowedCommands.join(', ')}
- **Timeout:** ${selectedAgent.securitySettings.timeout ? `${selectedAgent.securitySettings.timeout}s` : 'No limit'}
- **File Operations:** ${selectedAgent.securitySettings.allowFileOperations ? '✅ Allowed' : '❌ Restricted'}
- **Git Operations:** ${selectedAgent.securitySettings.allowGitOperations ? '✅ Allowed' : '❌ Restricted'}
- **Network Access:** ${selectedAgent.securitySettings.allowNetworkAccess ? '✅ Allowed' : '❌ Restricted'}
- **CLI Flags:** ${selectedAgent.securitySettings.cliFlags.join(' ')}

Agent is now ready for use with \`codex_execute\`.`;

    return this.createSuccessResult(output, 'codex_agent_select', {
      action: 'select',
      selectedAgent: {
        id: selectedAgent.id,
        name: selectedAgent.name,
        description: selectedAgent.description,
        securitySettings: selectedAgent.securitySettings
      }
    });
  }

  private getAgentInfo(agentId: string): CallToolResult {
    const agent = this.availableAgents.get(agentId);
    if (!agent) {
      return this.createErrorResult(`Agent not found: ${agentId}`, 'codex_agent_select');
    }

    const output = `**Agent Information: ${agent.name}**

**Basic Details:**
- **ID:** \`${agent.id}\`
- **Name:** ${agent.name}
- **Description:** ${agent.description}
- **Model:** ${agent.model}
- **Default Working Directory:** ${agent.defaultWorkingDirectory || 'Current directory'}
- **Max Execution Time:** ${agent.maxExecutionTime ? `${agent.maxExecutionTime}s` : 'Unlimited'}

**Security Settings:**
- **CLI Flags:** ${agent.securitySettings.cliFlags.join(' ')}
- **Timeout:** ${agent.securitySettings.timeout ? `${agent.securitySettings.timeout}s` : 'No limit'}
- **File Operations:** ${agent.securitySettings.allowFileOperations ? '✅ Allowed' : '❌ Restricted'}
- **Git Operations:** ${agent.securitySettings.allowGitOperations ? '✅ Allowed' : '❌ Restricted'}
- **Network Access:** ${agent.securitySettings.allowNetworkAccess ? '✅ Allowed' : '❌ Restricted'}

**Allowed Commands:**
${agent.securitySettings.allowedCommands.map(cmd => `- \`${cmd}\``).join('\n')}

**Restricted Directories:**
${agent.securitySettings.restrictedDirectories.map(dir => `- \`${dir}\``).join('\n')}

Use \`codex_agent_select\` with action "select" to activate this agent.`;

    return this.createSuccessResult(output, 'codex_agent_select', {
      action: 'info',
      agentInfo: {
        id: agent.id,
        name: agent.name,
        description: agent.description,
        model: agent.model,
        securitySettings: agent.securitySettings,
        defaultWorkingDirectory: agent.defaultWorkingDirectory,
        maxExecutionTime: agent.maxExecutionTime
      }
    });
  }

  private applyConfiguration(agent: CodexAgentConfig, configure: Record<string, any>): void {
    if (configure.securityPreset) {
      const preset = SECURITY_PRESETS[configure.securityPreset as SecurityPreset];
      if (preset) {
        agent.securitySettings = { ...preset };
      }
    }

    if (configure.customSecurity) {
      const custom = configure.customSecurity;
      if (custom.allowedCommands) {
        agent.securitySettings.allowedCommands = custom.allowedCommands;
      }
      if (custom.timeout !== undefined) {
        agent.securitySettings.timeout = custom.timeout;
      }
      if (custom.allowFileOperations !== undefined) {
        agent.securitySettings.allowFileOperations = custom.allowFileOperations;
      }
      if (custom.allowGitOperations !== undefined) {
        agent.securitySettings.allowGitOperations = custom.allowGitOperations;
      }
      if (custom.allowNetworkAccess !== undefined) {
        agent.securitySettings.allowNetworkAccess = custom.allowNetworkAccess;
      }
    }
  }

  private getSecurityLevel(settings: any): string {
    const restrictiveFactors = [
      !settings.allowFileOperations,
      !settings.allowGitOperations,
      !settings.allowNetworkAccess,
      settings.allowedCommands.length < 10,
      settings.timeout && settings.timeout < 300
    ].filter(Boolean).length;

    if (restrictiveFactors >= 4) return 'High Security';
    if (restrictiveFactors >= 2) return 'Medium Security';
    return 'Low Security';
  }

  private initializeDefaultAgents(): void {
    // Web Development Agent (Codex)
    this.availableAgents.set('web-development-agent-codex', {
      id: 'web-development-agent-codex',
      name: 'Web Development Agent (Codex)',
      description: 'Specialized agent for web development tasks including React, Vue, Angular, Node.js, and modern web frameworks',
      model: 'qwen3:4b-instruct',
      securitySettings: SECURITY_PRESETS.webdev,
      defaultWorkingDirectory: process.cwd(),
      maxExecutionTime: 600
    });

    // General Development Agent
    this.availableAgents.set('general-development-codex', {
      id: 'general-development-codex',
      name: 'General Development Agent',
      description: 'General-purpose development agent for various programming tasks and languages',
      model: 'qwen3:4b-instruct',
      securitySettings: SECURITY_PRESETS.default,
      defaultWorkingDirectory: process.cwd(),
      maxExecutionTime: 300
    });

    // Restricted Agent
    this.availableAgents.set('restricted-codex', {
      id: 'restricted-codex',
      name: 'Restricted Codex Agent',
      description: 'Read-only agent for safe code analysis and inspection without modification capabilities',
      model: 'qwen3:4b-instruct',
      securitySettings: SECURITY_PRESETS.restricted,
      defaultWorkingDirectory: process.cwd(),
      maxExecutionTime: 120
    });

    console.log(`🤖 [CODEX-AGENT-SELECT] Initialized ${this.availableAgents.size} default agents`);
  }

  /**
   * Add a custom agent configuration
   */
  public addAgent(agent: CodexAgentConfig): void {
    this.availableAgents.set(agent.id, agent);
    console.log(`➕ [CODEX-AGENT-SELECT] Added custom agent: ${agent.name}`);
  }

  /**
   * Get an agent configuration by ID
   */
  public getAgent(agentId: string): CodexAgentConfig | undefined {
    return this.availableAgents.get(agentId);
  }

  /**
   * Get all available agents
   */
  public getAllAgents(): CodexAgentConfig[] {
    return Array.from(this.availableAgents.values());
  }
}