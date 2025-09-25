/**
 * Codex Tool Provider
 * Main provider for Codex CLI functionality with agent-specific configurations
 */

import { injectable, inject } from 'tsyringe';
import { ToolProvider, Tool, ToolExecutionContext, ToolRegistry } from '../../tool-registry';
import { CallToolResult } from '@aglit-ai/types';
import { SetupConfig, SetupStatus, SetupResult, SetupContext, CLISetupConfig } from '@aglit-ai/types';
import { CodexTool } from './base-codex-tool';

// Import individual tool classes
import { CodexExecuteTool } from './tools/codex-execute';
import { CodexAgentSelectTool } from './tools/codex-agent-select';
import { CodexConfigTool } from './tools/codex-config';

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
      id: (tool as any).id,
      name: (tool as any).name,
      description: (tool as any).description,
      category: (tool as any).category,
      inputSchema: (tool as any).inputSchema,
      outputSchema: (tool as any).outputSchema,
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
        (tool as any).validateArgs?.(args);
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
      id: (tool as any).id,
      name: (tool as any).name,
      description: (tool as any).description,
      category: (tool as any).category,
      inputSchema: (tool as any).inputSchema,
      outputSchema: (tool as any).outputSchema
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
      const versionResult = await this.toolRegistry.executeTool({
        name: 'execute_command',
        arguments: {
          command: `${codexCliName} --version`,
          timeout: 5000
        },
        context: {}
      });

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
          const versionResult = await this.toolRegistry.executeTool({
            name: 'execute_command',
            arguments: { command: `${codexCliName} --version`, timeout: 5000 },
            context: {}
          });

          if (!versionResult.isError && versionResult.content?.[0]?.text) {
            versionInfo = (versionResult.content[0] as any).text.trim();
          }

          // Get available tools
          const toolsResult = await this.toolRegistry.executeTool({
            name: 'execute_command',
            arguments: { command: `${codexCliName} --list-tools`, timeout: 10000 },
            context: {}
          });

          if (!toolsResult.isError && toolsResult.content?.[0]?.text) {
            availableTools = (toolsResult.content[0] as any).text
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

  // Setup system implementation
  getSetupConfig(): CLISetupConfig {
    return {
      type: 'cli',
      name: 'Codex CLI',
      description: 'Codex CLI for advanced code generation and agent-specific configurations',
      guide: `I'll help you set up Codex CLI for advanced code generation and development workflows. This enables:

**What you'll get access to:**
- Advanced AI-powered code generation and completion
- Agent-specific configurations and workflows
- Multi-language code analysis and refactoring
- Integrated development environment features
- Custom tool configurations and extensions
- Automated code review and optimization
- Context-aware development assistance

**Prerequisites included in setup:**
- A Codex account and API access
- Internet connection for CLI download and authentication
- Admin privileges to install software on your system
- Development environment setup (optional but recommended)

**The setup process:**
1. Install Codex CLI for your operating system
2. Configure authentication with your Codex account
3. Set up agent configurations and preferences
4. Verify connection and available tools
5. Test code generation capabilities

I can detect your operating system and provide specific installation commands. I'll also help configure agent-specific settings and troubleshoot any authentication or connectivity issues.

**Advanced features:**
- Agent selection and configuration management
- Custom tool execution environments
- Integration with local development tools
- Secure API key management
- Performance optimization settings
- Multi-project workspace support`,
      cliName: 'codex',
      installCommands: {
        macos: [
          'brew install codex-cli',
          '# Alternative: Download from https://codex.example.com/releases'
        ],
        windows: [
          'winget install Codex.CLI',
          '# Alternative: Download installer from https://codex.example.com/releases'
        ],
        linux: [
          'curl -fsSL https://codex.example.com/install.sh | sh',
          '# Or download binary from https://codex.example.com/releases'
        ]
      },
      authCommands: [
        'codex auth login',
        '# Follow the prompts to authenticate with your account'
      ],
      verificationCommand: 'codex --version && codex auth status',
      environmentVariables: {
        'CODEX_CLI_NAME': 'Optional: Custom CLI executable name (default: codex)',
        'CODEX_API_TOKEN': 'Optional: API token for headless authentication',
        'CODEX_CONFIG_PATH': 'Optional: Custom configuration file path'
      },
      troubleshootingSteps: [
        'Verify Codex CLI is installed: codex --version',
        'Check authentication status: codex auth status',
        'Try re-authenticating: codex auth logout && codex auth login',
        'For network issues: check firewall and proxy settings',
        'Verify API access: check account permissions and limits',
        'For installation issues: try manual download and installation',
        'Check system requirements: ensure compatible OS and architecture',
        'For config issues: try resetting: codex config reset'
      ]
    };
  }

  async checkSetupStatus(context?: SetupContext): Promise<SetupStatus> {
    try {
      const isAvailable = await this.checkCodexAvailability();

      if (!isAvailable) {
        return {
          isConfigured: false,
          isAuthenticated: false,
          lastChecked: new Date(),
          errors: ['Codex CLI is not installed or not accessible in PATH']
        };
      }

      // Get detailed Codex information
      const info = await this.getCodexInfo();

      return {
        isConfigured: isAvailable,
        isAuthenticated: info.available, // Assumes availability indicates proper auth
        lastChecked: new Date(),
        version: info.version || 'Unknown',
        capabilities: [
          'Code Generation',
          'Agent Configuration',
          'Custom Tool Execution',
          'Multi-language Support',
          'Development Workflows',
          'Code Analysis',
          'Automated Refactoring',
          'Context-aware Assistance'
        ],
        connectionInfo: {
          cliName: info.cliName,
          availableTools: info.availableTools || [],
          toolCount: info.toolCount || 0,
          registeredTools: info.registeredCodexTools || []
        }
      };
    } catch (error) {
      return {
        isConfigured: false,
        isAuthenticated: false,
        lastChecked: new Date(),
        errors: [error instanceof Error ? error.message : 'Unknown Codex setup error']
      };
    }
  }

  async initiateSetup(params?: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
    try {
      const status = await this.checkSetupStatus(context);

      if (!status.isConfigured) {
        // Get OS-specific install commands
        const os = context?.operatingSystem || this.detectOperatingSystem();
        const setupConfig = this.getSetupConfig();
        const installCommands = setupConfig.installCommands[os] || setupConfig.installCommands.macos;

        return {
          success: false,
          message: 'Codex CLI not installed',
          errors: ['Codex CLI is not installed or not accessible'],
          nextSteps: [
            `Install Codex CLI for ${os}:`,
            ...(installCommands || []),
            'Restart your terminal/command prompt',
            'Run setup again to continue with authentication'
          ],
          status
        };
      }

      if (!status.isAuthenticated) {
        return {
          success: true,
          message: 'Codex CLI is installed. Ready for authentication.',
          nextSteps: [
            'Run: codex auth login',
            'Follow the authentication prompts',
            'Configure your preferred agent settings',
            'Return here to verify the connection'
          ],
          status
        };
      }

      return {
        success: true,
        message: 'Codex CLI is already set up and authenticated!',
        status
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
      return {
        success: false,
        message: `Failed to initiate Codex setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context)
      };
    }
  }

  async completeSetup(params: Record<string, any>, context?: SetupContext): Promise<SetupResult> {
    try {
      // Verify the setup is working
      const status = await this.checkSetupStatus(context);

      if (!status.isConfigured) {
        return {
          success: false,
          message: 'Codex CLI is still not installed',
          errors: ['Please install Codex CLI first'],
          status
        };
      }

      if (!status.isAuthenticated) {
        return {
          success: false,
          message: 'Codex CLI authentication not completed',
          errors: ['Please run: codex auth login'],
          nextSteps: [
            'Run: codex auth login',
            'Complete the authentication process',
            'Try setup completion again'
          ],
          status
        };
      }

      // Test the connection by getting Codex info
      try {
        const info = await this.getCodexInfo();

        if (!info.available) {
          return {
            success: false,
            message: 'Codex CLI connection test failed',
            errors: [`Test failed: ${info.error || 'Unknown error'}`],
            status
          };
        }
      } catch (error) {
        return {
          success: false,
          message: 'Failed to test Codex CLI connection',
          errors: [error instanceof Error ? error.message : 'Unknown test error'],
          status
        };
      }

      return {
        success: true,
        message: 'Codex CLI setup completed successfully! You can now use advanced code generation and agent configurations.',
        status
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown completion error';
      return {
        success: false,
        message: `Failed to complete Codex setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context)
      };
    }
  }

  async resetSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      // Attempt to logout from Codex CLI
      const codexCliName = process.env.CODEX_CLI_NAME || 'codex';

      try {
        await this.toolRegistry.executeTool({
          name: 'execute_command',
          arguments: {
            command: `${codexCliName} auth logout`,
            timeout: 10000
          },
          context: {}
        });
      } catch (error) {
        console.warn('Failed to logout from Codex CLI:', error);
        // Continue with reset even if logout fails
      }

      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message: 'Codex CLI authentication has been reset. You will need to re-authenticate.',
        nextSteps: [
          'Run: codex auth login',
          'Complete authentication process',
          'Configure your agent preferences',
          'Verify connection works correctly'
        ],
        status
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
      return {
        success: false,
        message: `Failed to reset Codex setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context)
      };
    }
  }

  private detectOperatingSystem(): 'macos' | 'windows' | 'linux' {
    const platform = process.platform;
    switch (platform) {
      case 'darwin': return 'macos';
      case 'win32': return 'windows';
      default: return 'linux';
    }
  }
}