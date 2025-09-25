import { BaseCodexTool, CodexAgentConfig } from '../base-codex-tool';
import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext, ToolRegistry } from '../../../tool-registry';
import { CodexSecurityValidator } from '../utils/security';

export class CodexExecuteTool extends BaseCodexTool {
  private toolRegistry?: ToolRegistry;

  get id(): string {
    return 'codex_execute';
  }

  get name(): string {
    return 'Codex Execute';
  }

  get description(): string {
    return 'Execute commands and development tasks using the Codex system with agent-specific configurations and security settings.';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        prompt: {
          type: 'string',
          description: 'The task or command to execute with Codex'
        },
        agentId: {
          type: 'string',
          description: 'The Codex agent to use for execution',
          default: 'web-development-agent-codex'
        },
        workingDirectory: {
          type: 'string',
          description: 'The directory to run the command in',
          default: process.cwd()
        },
        tools: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of specific tools to make available',
          default: []
        },
        securityOverride: {
          type: 'object',
          description: 'Override default security settings (use with caution)',
          properties: {
            allowedCommands: {
              type: 'array',
              items: { type: 'string' }
            },
            timeout: { type: 'number' },
            additionalFlags: {
              type: 'array',
              items: { type: 'string' }
            }
          }
        }
      },
      required: ['prompt']
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        output: { type: 'string', description: 'The output from Codex execution' },
        success: { type: 'boolean', description: 'Whether the execution was successful' },
        agentId: { type: 'string', description: 'The agent used for execution' },
        workingDirectory: { type: 'string', description: 'The directory where the command was executed' },
        executionTime: { type: 'number', description: 'Execution time in milliseconds' }
      }
    };
  }

  setToolRegistry(toolRegistry: ToolRegistry): void {
    this.toolRegistry = toolRegistry;
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext,
    agentConfig?: CodexAgentConfig
  ): Promise<CallToolResult> {
    try {
      const startTime = Date.now();
      const {
        prompt,
        agentId = 'web-development-agent-codex',
        workingDirectory = process.cwd(),
        tools = [],
        securityOverride
      } = args;

      if (!prompt) {
        return this.createErrorResult('Prompt is required for Codex execution', 'codex_execute');
      }

      if (!this.toolRegistry) {
        return this.createErrorResult('ToolRegistry not available', 'codex_execute');
      }

      // Get agent configuration
      const effectiveAgentConfig = agentConfig || this.getDefaultAgentConfig(agentId);

      // Apply security overrides if provided
      if (securityOverride) {
        this.applySecurityOverrides(effectiveAgentConfig, securityOverride);
      }

      // Validate security settings
      this.validateWithSecurity(args, effectiveAgentConfig.securitySettings);

      console.log(`🔧 [CODEX-EXECUTE] Executing with agent: ${agentId}`);
      console.log(`📁 [CODEX-EXECUTE] Working directory: ${workingDirectory}`);

      // Send initial progress update
      if (context?.streamUpdate) {
        context.streamUpdate('progress', {
          phase: 'initializing',
          message: `Initializing Codex execution with ${effectiveAgentConfig.name}...`,
          progress: 0,
          agentId,
          workingDirectory
        });
      }

      // Build CLI command for Codex
      const command = this.buildCodexCommand(prompt, effectiveAgentConfig, tools);

      // Setup periodic progress updates
      const progressInterval = setInterval(() => {
        if (context?.streamUpdate) {
          context.streamUpdate('progress', {
            phase: 'executing',
            message: `Codex is processing your request... (${effectiveAgentConfig.name})`,
            progress: 50,
            agentId,
            command
          });
        }
      }, 30000);

      try {
        // Execute using the terminal provider
        const executeResult = await this.toolRegistry.executeTool({
          name: 'execute_command',
          arguments: {
            command,
            workingDirectory,
            timeout: effectiveAgentConfig.securitySettings.timeout ?
              effectiveAgentConfig.securitySettings.timeout * 1000 : 0,
            streaming: true,
            codexMode: true // Flag for Codex-specific processing
          },
          context: {
            sessionId: context?.sessionId,
            agentId: context?.agentId,
            streamUpdate: context?.streamUpdate
          }
        });

        clearInterval(progressInterval);

        const executionTime = Date.now() - startTime;
        const success = executeResult && !executeResult.isError;
        const output = this.extractOutputFromExecuteResult(executeResult);

        // Send completion update
        if (context?.streamUpdate) {
          context.streamUpdate('progress', {
            phase: 'completed',
            message: 'Codex execution completed',
            progress: 100,
            agentId,
            executionTime
          });
        }

        return this.createSuccessResult(
          `**Codex Execution Results (${effectiveAgentConfig.name}):**

**Working Directory:** ${workingDirectory}

**Agent:** ${effectiveAgentConfig.name} (${agentId})

**Prompt:** ${prompt}

**Output:**
\`\`\`
${output}
\`\`\`

**Status:** ${success ? '✅ Success' : '❌ Failed'}
**Execution Time:** ${executionTime}ms`,
          'codex_execute',
          {
            agentId,
            workingDirectory,
            success,
            executionTime,
            securitySettings: effectiveAgentConfig.securitySettings
          }
        );

      } catch (error) {
        clearInterval(progressInterval);

        if (context?.streamUpdate) {
          context.streamUpdate('progress', {
            phase: 'error',
            message: `Codex execution failed: ${error instanceof Error ? error.message : String(error)}`,
            progress: 0,
            agentId,
            error: true
          });
        }

        throw error;
      }

    } catch (error) {
      console.error('❌ [CODEX-EXECUTE] Execution error:', error);
      return this.createErrorResult(
        `Failed to execute Codex: ${error instanceof Error ? error.message : String(error)}`,
        'codex_execute'
      );
    }
  }

  private getDefaultAgentConfig(agentId: string): CodexAgentConfig {
    // This would typically be loaded from a configuration service
    // For now, return a default configuration
    return {
      id: agentId,
      name: 'Web Development Agent (Codex)',
      description: 'Default Codex agent for web development tasks',
      model: 'qwen3:4b-instruct',
      securitySettings: {
        cliFlags: ['--scope', 'project'],
        timeout: 600,
        allowedCommands: ['npm', 'git', 'node', 'npx', 'yarn', 'pnpm'],
        restrictedDirectories: ['/etc', '/usr', '/sys'],
        allowFileOperations: true,
        allowGitOperations: true,
        allowNetworkAccess: true
      }
    };
  }

  private applySecurityOverrides(
    agentConfig: CodexAgentConfig,
    overrides: Record<string, any>
  ): void {
    if (overrides.allowedCommands) {
      agentConfig.securitySettings.allowedCommands = overrides.allowedCommands;
    }
    if (overrides.timeout) {
      agentConfig.securitySettings.timeout = overrides.timeout;
    }
    if (overrides.additionalFlags) {
      agentConfig.securitySettings.cliFlags.push(...overrides.additionalFlags);
    }
  }

  private buildCodexCommand(
    prompt: string,
    agentConfig: CodexAgentConfig,
    tools: string[]
  ): string {
    const codexCliName = process.env.CODEX_CLI_NAME || 'codex';
    let command = `echo "" | ${codexCliName}`;

    // Add CLI flags with environment variable expansion
    const expandedFlags = CodexSecurityValidator.expandEnvironmentVariables(
      agentConfig.securitySettings.cliFlags
    );

    if (expandedFlags.length > 0) {
      command += ` ${expandedFlags.join(' ')}`;
    }

    // Add agent specification
    command += ` --agent ${agentConfig.id}`;

    // Add non-interactive mode
    command += ` --print`;

    // Add tools specification if provided
    if (tools.length > 0) {
      command += ` --tools ${tools.join(',')}`;
    }

    // Add the prompt (escape quotes)
    const escapedPrompt = prompt.replace(/"/g, '\\"');
    command += ` "${escapedPrompt}"`;

    return command;
  }

  private extractOutputFromExecuteResult(executeResult: any): string {
    if (!executeResult) {
      return 'No output generated';
    }

    if (executeResult.content && Array.isArray(executeResult.content)) {
      const textContent = executeResult.content.find((c: any) => c.type === 'text');
      if (textContent) {
        const text = textContent.text;
        // Extract output section from terminal tool response
        const outputMatch = text.match(/\*\*Output:\*\*\s*```\s*([\s\S]*?)\s*```/);
        if (outputMatch) {
          return outputMatch[1].trim();
        }
        return text;
      }
    }

    if (typeof executeResult === 'string') {
      return executeResult;
    }

    return 'No output generated';
  }
}