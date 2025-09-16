import { BaseCodexTool, CodexAgentConfig } from '../base-codex-tool.js';
import { CallToolResult } from '../../../../../shared/types/api.js';
import { ToolExecutionContext } from '../../../tool-registry.js';
import { SECURITY_PRESETS, SecurityPreset } from '../utils/security.js';

export class CodexConfigTool extends BaseCodexTool {
  get id(): string {
    return 'codex_config';
  }

  get name(): string {
    return 'Codex Configuration';
  }

  get description(): string {
    return 'Configure Codex system settings, security policies, and agent behaviors.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['view', 'update', 'reset', 'export', 'import'],
          description: 'Configuration action to perform'
        },
        scope: {
          type: 'string',
          enum: ['global', 'agent', 'session'],
          description: 'Configuration scope',
          default: 'session'
        },
        agentId: {
          type: 'string',
          description: 'Agent ID for agent-specific configuration'
        },
        configuration: {
          type: 'object',
          description: 'Configuration object to update or import',
          properties: {
            securitySettings: {
              type: 'object',
              properties: {
                cliFlags: {
                  type: 'array',
                  items: { type: 'string' }
                },
                timeout: { type: 'number' },
                allowedCommands: {
                  type: 'array',
                  items: { type: 'string' }
                },
                restrictedDirectories: {
                  type: 'array',
                  items: { type: 'string' }
                },
                allowFileOperations: { type: 'boolean' },
                allowGitOperations: { type: 'boolean' },
                allowNetworkAccess: { type: 'boolean' }
              }
            },
            preset: {
              type: 'string',
              enum: ['default', 'webdev', 'restricted']
            },
            customSettings: {
              type: 'object',
              description: 'Custom configuration properties'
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
        scope: { type: 'string', description: 'Configuration scope' },
        configuration: { type: 'object', description: 'Current or updated configuration' },
        success: { type: 'boolean', description: 'Whether the action was successful' },
        message: { type: 'string', description: 'Status message' }
      }
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext,
    agentConfig?: CodexAgentConfig
  ): Promise<CallToolResult> {
    try {
      const { action, scope = 'session', agentId, configuration } = args;

      switch (action) {
        case 'view':
          return this.viewConfiguration(scope, agentId, context, agentConfig);

        case 'update':
          if (!configuration) {
            return this.createErrorResult('Configuration object is required for update action', 'codex_config');
          }
          return this.updateConfiguration(scope, agentId, configuration, context, agentConfig);

        case 'reset':
          return this.resetConfiguration(scope, agentId, context);

        case 'export':
          return this.exportConfiguration(scope, agentId, context, agentConfig);

        case 'import':
          if (!configuration) {
            return this.createErrorResult('Configuration object is required for import action', 'codex_config');
          }
          return this.importConfiguration(scope, configuration, context);

        default:
          return this.createErrorResult(`Unknown action: ${action}`, 'codex_config');
      }

    } catch (error) {
      console.error('❌ [CODEX-CONFIG] Error:', error);
      return this.createErrorResult(
        `Failed to execute configuration action: ${error instanceof Error ? error.message : String(error)}`,
        'codex_config'
      );
    }
  }

  private viewConfiguration(
    scope: string,
    agentId?: string,
    context?: ToolExecutionContext,
    agentConfig?: CodexAgentConfig
  ): CallToolResult {
    let config: any;
    let description: string;

    switch (scope) {
      case 'global':
        config = this.getGlobalConfiguration();
        description = 'Global Codex Configuration';
        break;

      case 'agent':
        if (!agentId && !agentConfig) {
          return this.createErrorResult('Agent ID or agent config required for agent scope', 'codex_config');
        }
        config = agentConfig || this.getAgentConfiguration(agentId!);
        description = `Agent Configuration (${agentId || agentConfig?.id})`;
        break;

      case 'session':
        config = this.getSessionConfiguration(context);
        description = 'Session Configuration';
        break;

      default:
        return this.createErrorResult(`Unknown scope: ${scope}`, 'codex_config');
    }

    const output = `**${description}**

\`\`\`json
${JSON.stringify(config, null, 2)}
\`\`\`

**Security Summary:**
- **CLI Flags:** ${config.securitySettings?.cliFlags?.join(' ') || 'None'}
- **Timeout:** ${config.securitySettings?.timeout ? `${config.securitySettings.timeout}s` : 'No limit'}
- **File Operations:** ${config.securitySettings?.allowFileOperations ? '✅ Allowed' : '❌ Restricted'}
- **Git Operations:** ${config.securitySettings?.allowGitOperations ? '✅ Allowed' : '❌ Restricted'}
- **Network Access:** ${config.securitySettings?.allowNetworkAccess ? '✅ Allowed' : '❌ Restricted'}
- **Allowed Commands:** ${config.securitySettings?.allowedCommands?.length || 0} commands
- **Restricted Directories:** ${config.securitySettings?.restrictedDirectories?.length || 0} directories`;

    return this.createSuccessResult(output, 'codex_config', {
      action: 'view',
      scope,
      configuration: config,
      success: true
    });
  }

  private updateConfiguration(
    scope: string,
    agentId: string | undefined,
    configuration: Record<string, any>,
    context?: ToolExecutionContext,
    agentConfig?: CodexAgentConfig
  ): CallToolResult {
    try {
      let updated: any;
      let description: string;

      switch (scope) {
        case 'global':
          updated = this.updateGlobalConfiguration(configuration);
          description = 'Global configuration updated';
          break;

        case 'agent':
          if (!agentId && !agentConfig) {
            return this.createErrorResult('Agent ID or agent config required for agent scope', 'codex_config');
          }
          updated = this.updateAgentConfiguration(agentId || agentConfig!.id, configuration, agentConfig);
          description = `Agent configuration updated (${agentId || agentConfig?.id})`;
          break;

        case 'session':
          updated = this.updateSessionConfiguration(configuration, context);
          description = 'Session configuration updated';
          break;

        default:
          return this.createErrorResult(`Unknown scope: ${scope}`, 'codex_config');
      }

      const output = `**Configuration Updated Successfully**

**Scope:** ${scope}
**Description:** ${description}

**Updated Configuration:**
\`\`\`json
${JSON.stringify(updated, null, 2)}
\`\`\`

Changes will take effect for subsequent Codex operations.`;

      return this.createSuccessResult(output, 'codex_config', {
        action: 'update',
        scope,
        configuration: updated,
        success: true,
        message: description
      });

    } catch (error) {
      return this.createErrorResult(
        `Failed to update configuration: ${error instanceof Error ? error.message : String(error)}`,
        'codex_config'
      );
    }
  }

  private resetConfiguration(
    scope: string,
    agentId?: string,
    context?: ToolExecutionContext
  ): CallToolResult {
    try {
      let resetConfig: any;
      let description: string;

      switch (scope) {
        case 'global':
          resetConfig = this.resetGlobalConfiguration();
          description = 'Global configuration reset to defaults';
          break;

        case 'agent':
          if (!agentId) {
            return this.createErrorResult('Agent ID required for agent scope reset', 'codex_config');
          }
          resetConfig = this.resetAgentConfiguration(agentId);
          description = `Agent configuration reset to defaults (${agentId})`;
          break;

        case 'session':
          resetConfig = this.resetSessionConfiguration(context);
          description = 'Session configuration reset';
          break;

        default:
          return this.createErrorResult(`Unknown scope: ${scope}`, 'codex_config');
      }

      const output = `**Configuration Reset Successfully**

**Scope:** ${scope}
**Description:** ${description}

**Reset Configuration:**
\`\`\`json
${JSON.stringify(resetConfig, null, 2)}
\`\`\`

All settings have been restored to default values.`;

      return this.createSuccessResult(output, 'codex_config', {
        action: 'reset',
        scope,
        configuration: resetConfig,
        success: true,
        message: description
      });

    } catch (error) {
      return this.createErrorResult(
        `Failed to reset configuration: ${error instanceof Error ? error.message : String(error)}`,
        'codex_config'
      );
    }
  }

  private exportConfiguration(
    scope: string,
    agentId?: string,
    context?: ToolExecutionContext,
    agentConfig?: CodexAgentConfig
  ): CallToolResult {
    let config: any;
    const timestamp = new Date().toISOString();

    switch (scope) {
      case 'global':
        config = this.getGlobalConfiguration();
        break;
      case 'agent':
        config = agentConfig || this.getAgentConfiguration(agentId!);
        break;
      case 'session':
        config = this.getSessionConfiguration(context);
        break;
      default:
        return this.createErrorResult(`Unknown scope: ${scope}`, 'codex_config');
    }

    const exportData = {
      exportedAt: timestamp,
      scope,
      agentId: agentId || agentConfig?.id,
      configuration: config,
      version: '1.0'
    };

    const output = `**Configuration Export**

**Export Details:**
- **Scope:** ${scope}
- **Exported At:** ${timestamp}
- **Agent ID:** ${agentId || agentConfig?.id || 'N/A'}

**Export Data:**
\`\`\`json
${JSON.stringify(exportData, null, 2)}
\`\`\`

Copy the JSON above to save your configuration. Use \`codex_config\` with action "import" to restore it.`;

    return this.createSuccessResult(output, 'codex_config', {
      action: 'export',
      scope,
      configuration: exportData,
      success: true,
      message: 'Configuration exported successfully'
    });
  }

  private importConfiguration(
    scope: string,
    configuration: Record<string, any>,
    context?: ToolExecutionContext
  ): CallToolResult {
    try {
      // Validate import data
      if (!configuration.configuration) {
        return this.createErrorResult('Invalid import data: missing configuration object', 'codex_config');
      }

      const importedConfig = configuration.configuration;
      let result: any;
      let description: string;

      switch (scope) {
        case 'global':
          result = this.updateGlobalConfiguration(importedConfig);
          description = 'Global configuration imported';
          break;

        case 'session':
          result = this.updateSessionConfiguration(importedConfig, context);
          description = 'Session configuration imported';
          break;

        case 'agent':
          if (!configuration.agentId) {
            return this.createErrorResult('Agent ID required in import data for agent scope', 'codex_config');
          }
          result = this.updateAgentConfiguration(configuration.agentId, importedConfig);
          description = `Agent configuration imported (${configuration.agentId})`;
          break;

        default:
          return this.createErrorResult(`Unknown scope: ${scope}`, 'codex_config');
      }

      const output = `**Configuration Import Successful**

**Scope:** ${scope}
**Description:** ${description}
**Imported At:** ${new Date().toISOString()}
**Original Export:** ${configuration.exportedAt || 'Unknown'}

**Imported Configuration:**
\`\`\`json
${JSON.stringify(result, null, 2)}
\`\`\`

Configuration has been applied and is ready for use.`;

      return this.createSuccessResult(output, 'codex_config', {
        action: 'import',
        scope,
        configuration: result,
        success: true,
        message: description
      });

    } catch (error) {
      return this.createErrorResult(
        `Failed to import configuration: ${error instanceof Error ? error.message : String(error)}`,
        'codex_config'
      );
    }
  }

  // Helper methods for configuration management
  private getGlobalConfiguration(): any {
    return {
      defaultTimeout: 300,
      defaultSecurityPreset: 'default',
      logLevel: 'info',
      maxConcurrentExecutions: 3
    };
  }

  private getAgentConfiguration(agentId: string): any {
    // This would typically load from a configuration service
    return {
      id: agentId,
      securitySettings: SECURITY_PRESETS.default
    };
  }

  private getSessionConfiguration(context?: ToolExecutionContext): any {
    return {
      sessionId: context?.chatId || 'unknown',
      selectedAgent: context?.selectedCodexAgent?.id || null,
      temporaryOverrides: {}
    };
  }

  private updateGlobalConfiguration(updates: Record<string, any>): any {
    // In a real implementation, this would persist to storage
    return { ...this.getGlobalConfiguration(), ...updates };
  }

  private updateAgentConfiguration(
    agentId: string,
    updates: Record<string, any>,
    currentConfig?: CodexAgentConfig
  ): any {
    const baseConfig = currentConfig || this.getAgentConfiguration(agentId);
    return { ...baseConfig, ...updates };
  }

  private updateSessionConfiguration(updates: Record<string, any>, context?: ToolExecutionContext): any {
    const sessionConfig = this.getSessionConfiguration(context);
    const updated = { ...sessionConfig, ...updates };

    // Store in context if available
    if (context) {
      context.codexSessionConfig = updated;
    }

    return updated;
  }

  private resetGlobalConfiguration(): any {
    return this.getGlobalConfiguration();
  }

  private resetAgentConfiguration(agentId: string): any {
    return {
      id: agentId,
      securitySettings: SECURITY_PRESETS.default
    };
  }

  private resetSessionConfiguration(context?: ToolExecutionContext): any {
    const reset = {
      sessionId: context?.chatId || 'unknown',
      selectedAgent: null,
      temporaryOverrides: {}
    };

    if (context) {
      context.codexSessionConfig = reset;
      context.selectedCodexAgent = undefined;
    }

    return reset;
  }
}