/**
 * Codex Tool Provider
 * Main provider for Codex CLI functionality with agent-specific configurations
 */

import { injectable, inject } from 'tsyringe';
import { ToolProvider, Tool, ToolExecutionContext, ToolRegistry } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { CodexTool } from './base-codex-tool.js';

// Import individual tool classes
import { CodexExecuteTool } from './tools/codex-execute.js';
import { CodexAgentSelectTool } from './tools/codex-agent-select.js';
import { CodexConfigTool } from './tools/codex-config.js';

@injectable()
export class CodexToolProvider implements ToolProvider {
  name = 'Codex';
  requiresAuth = false;
  private tools: Map<string, CodexTool> = new Map();

  constructor(
    @inject('ToolRegistry') private toolRegistry: ToolRegistry
  ) {
    this.registerTools([
      CodexExecuteTool,
      CodexAgentSelectTool,
      CodexConfigTool
    ]);

    console.log(`🔧 [CODEX-PROVIDER] Initialized with ${this.tools.size} Codex tools`);
  }

  /**
   * Register Codex tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        const tool = new ToolClass();

        // Validate that tool implements the CodexTool interface properly
        if (!tool.id || !tool.name || !tool.description || !tool.inputSchema || typeof tool.execute !== 'function') {
          throw new Error(`Tool ${ToolClass.name} does not implement CodexTool interface properly. Missing: ${[
            !tool.id && 'id',
            !tool.name && 'name',
            !tool.description && 'description',
            !tool.inputSchema && 'inputSchema',
            typeof tool.execute !== 'function' && 'execute method'
          ].filter(Boolean).join(', ')}`);
        }

        // Set tool registry dependency for tools that need it
        if (typeof tool.setToolRegistry === 'function') {
          tool.setToolRegistry(this.toolRegistry);
        }

        this.tools.set(tool.id, tool);
        console.log(`✅ [CODEX-PROVIDER] Registered tool: ${tool.id}`);
      } catch (error) {
        console.error(`❌ [CODEX-PROVIDER] Failed to register tool ${ToolClass.name}:`, error);
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  getTools(): Tool[] {
    return Array.from(this.tools.values()).map(tool => ({
      id: tool.id,
      name: tool.name,
      description: tool.description,
      category: tool.category,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      providerId: this.name
    }));
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      console.log(`🔧 [CODEX-PROVIDER] Executing tool: ${toolName}`);

      // Dynamic tool lookup and execution
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown Codex tool: ${toolName}`);
      }

      // Get selected agent from context if available
      const selectedAgent = context?.selectedCodexAgent;

      // Validate arguments with security settings if agent is selected
      if (selectedAgent && tool.validateWithSecurity) {
        tool.validateWithSecurity(args, selectedAgent.securitySettings);
      } else {
        // Standard validation
        tool.validateArgs?.(args);
      }

      // Send initial execution update
      if (context?.streamUpdate) {
        context.streamUpdate('tool_start', {
          toolName,
          provider: this.name,
          agentId: selectedAgent?.id || 'default',
          timestamp: new Date().toISOString()
        });
      }

      // Execute the tool with agent configuration
      const result = await tool.execute(args, context, selectedAgent);

      // Send completion update
      if (context?.streamUpdate) {
        context.streamUpdate('tool_complete', {
          toolName,
          provider: this.name,
          agentId: selectedAgent?.id || 'default',
          success: !result.isError,
          timestamp: new Date().toISOString()
        });
      }

      return result;

    } catch (error) {
      console.error(`❌ [CODEX-PROVIDER] Error in ${toolName}:`, error);

      // Send error update
      if (context?.streamUpdate) {
        context.streamUpdate('tool_error', {
          toolName,
          provider: this.name,
          error: error instanceof Error ? error.message : String(error),
          timestamp: new Date().toISOString()
        });
      }

      return {
        content: [{
          type: 'text',
          text: `Error executing ${toolName}: ${error instanceof Error ? error.message : error}`
        }],
        isError: true,
        _meta: {
          toolName,
          provider: this.name,
          error: error instanceof Error ? error.message : String(error)
        }
      };
    }
  }

  /**
   * Get available tools metadata (for dynamic tool discovery)
   */
  getAvailableTools() {
    return Array.from(this.tools.values()).map(tool => ({
      id: tool.id,
      name: tool.name,
      description: tool.description,
      category: tool.category,
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema
    }));
  }

  /**
   * Get tool by ID (for external access)
   */
  getTool(toolId: string): CodexTool | undefined {
    return this.tools.get(toolId);
  }

  /**
   * Check if Codex CLI is available
   */
  async checkCodexAvailability(): Promise<boolean> {
    try {
      const codexCliName = process.env.CODEX_CLI_NAME || 'codex';

      // Execute a simple version check
      const versionResult = await this.toolRegistry.executeTool(
        'execute_command',
        {
          command: `${codexCliName} --version`,
          timeout: 5000
        },
        'system'
      );

      return !versionResult.isError;
    } catch (error) {
      console.warn('⚠️  [CODEX-PROVIDER] Codex CLI not available:', error);
      return false;
    }
  }

  /**
   * Get Codex system information
   */
  async getCodexInfo(): Promise<Record<string, any>> {
    try {
      const isAvailable = await this.checkCodexAvailability();
      const codexCliName = process.env.CODEX_CLI_NAME || 'codex';

      let versionInfo = 'Unknown';
      let availableTools: string[] = [];

      if (isAvailable) {
        try {
          // Get version
          const versionResult = await this.toolRegistry.executeTool(
            'execute_command',
            { command: `${codexCliName} --version`, timeout: 5000 },
            'system'
          );

          if (!versionResult.isError && versionResult.content?.[0]?.text) {
            versionInfo = versionResult.content[0].text.trim();
          }

          // Get available tools
          const toolsResult = await this.toolRegistry.executeTool(
            'execute_command',
            { command: `${codexCliName} --list-tools`, timeout: 10000 },
            'system'
          );

          if (!toolsResult.isError && toolsResult.content?.[0]?.text) {
            availableTools = toolsResult.content[0].text
              .split('\n')
              .map((line: string) => line.trim())
              .filter((line: string) => line.length > 0);
          }
        } catch (error) {
          console.warn('⚠️  [CODEX-PROVIDER] Failed to get Codex info:', error);
        }
      }

      return {
        available: isAvailable,
        cliName: codexCliName,
        version: versionInfo,
        availableTools,
        registeredCodexTools: Array.from(this.tools.keys()),
        toolCount: this.tools.size
      };
    } catch (error) {
      console.error('❌ [CODEX-PROVIDER] Error getting Codex info:', error);
      return {
        available: false,
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Initialize Codex provider with health checks
   */
  async initialize(): Promise<void> {
    console.log('🚀 [CODEX-PROVIDER] Initializing Codex provider...');

    const info = await this.getCodexInfo();

    if (info.available) {
      console.log(`✅ [CODEX-PROVIDER] Codex CLI is available (${info.version})`);
      console.log(`🔧 [CODEX-PROVIDER] Available Codex tools: ${info.availableTools?.length || 0}`);
    } else {
      console.warn('⚠️  [CODEX-PROVIDER] Codex CLI is not available. Some functionality may be limited.');
      console.warn('💡 [CODEX-PROVIDER] To enable Codex functionality, install the Codex CLI and set CODEX_CLI_NAME environment variable if needed.');
    }

    console.log(`📦 [CODEX-PROVIDER] Registered ${this.tools.size} Codex provider tools`);
  }
}