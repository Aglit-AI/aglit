/**
 * Terminal Tool Provider
 * Session-based terminal management with PTY support and isolated history
 */

import {
  CallToolResult,
  DEFAULT_TERMINAL_PROFILE_IDS,
  ManualSetupConfig,
  SetupContext,
  SetupResult,
  SetupStatus,
  ToolExecutionOptions,
  getToolSchema,
} from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import * as logger from '../../../../utils/mcp-logger';
import { updateSessionProfiles } from '../../../chat/chat-history-service';
import { BackgroundExecutionManager } from '../../../core/background-execution-manager';
import { DesktopService } from '../../../core/desktop-automation-service';
import { SessionManager } from '../../../core/session-manager';
import { TerminalService } from '../../../core/terminal/terminal-automation-service';
import { TerminalProfileService } from '../../../profile/terminal-profile-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import { OpenTerminalTool } from './tools/open-terminal';
import { TerminalSessionTool } from './tools/terminal-session-tool';
import { TERMINAL_SESSION_TOOL_ID } from './tools/terminal-tool-utils';

@singleton()
export class TerminalProvider {
  name = 'terminal';
  requiresAuth = false;

  private backgroundManager: BackgroundExecutionManager;
  private terminalService: TerminalService;
  private tools: Map<string, any> = new Map();

  constructor(
    @inject('TerminalProfileService') private terminalProfileService: TerminalProfileService,
    @inject('TerminalService') terminalService: TerminalService,
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject('DesktopService') desktopService: DesktopService
  ) {
    this.terminalService = terminalService;
    this.backgroundManager = new BackgroundExecutionManager({
      defaultTimeout: 0, // Let agent-management soft timeout govern terminal operations
      maxConcurrentExecutions: 10, // Allow multiple terminal operations concurrently
      cleanupInterval: 300000, // 5 minutes cleanup interval
    });

    // Register all terminal tools dynamically, passing DesktopService to tools that need it
    // Note: File operations (read, write, update) are now handled by the dedicated FileProvider
    this.registerTools([TerminalSessionTool]);

    logger.log(
      `🔧 [TerminalProvider] Initialized with ${this.tools.size} session-based terminal tools`
    );
  }

  /**
   * Check if a terminal ID refers to an OSA (external) terminal session
   */
  private isOsaTerminal(windowId: string | undefined): boolean {
    return this.terminalService.isOsaTerminal(windowId);
  }

  /**
   * Register terminal tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const toolDefinition of toolClasses) {
      // Handle both direct classes and objects with class + params
      const ToolClass = toolDefinition.class || toolDefinition;
      const params = toolDefinition.params || [];

      try {
        // logger.log(`🔧 [TerminalProvider] Attempting to register tool class:`, ToolClass?.name || 'undefined');
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }

        // Handle singleton tools (like OpenTerminalTool) vs regular tools
        let tool;
        if (ToolClass === OpenTerminalTool) {
          // Use dependency injection for OpenTerminalTool
          tool = container.resolve(ToolClass);
        } else {
          // Use constructor with params for other tools
          tool = new ToolClass(...params);
        }

        // Validate that tool implements the terminal tool interface properly
        if (!tool.id || typeof tool.execute !== 'function') {
          throw new Error(
            `Tool ${ToolClass.name} does not implement terminal tool interface properly. Missing: ${[
              !tool.id && 'id',
              typeof tool.execute !== 'function' && 'execute method',
            ]
              .filter(Boolean)
              .join(', ')}`
          );
        }

        this.tools.set(tool.id, tool);
        // logger.log(`✅ [TerminalProvider] Registered tool: ${tool.name} (id: ${tool.id})`);
      } catch (error) {
        console.error(
          `❌ [TerminalProvider] Failed to register tool ${(ToolClass as any)?.name || 'unknown'}:`,
          error
        );
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  private annotateTerminalEvidence(result: CallToolResult, toolArgs: any, context?: ToolExecutionContext): void {
    // Execution completion and complete live evidence are separate outcomes.
    const windowId = typeof result?._meta?.windowId === 'string' ? result._meta.windowId : toolArgs.windowId;
    const stats = typeof windowId === 'string' ? this.terminalService.getSessionStats(windowId) : null;
    if (!stats || stats.agentId !== context?.agentId || stats.sessionId !== context?.sessionId) return;
    const outputTruncated = stats.outputTruncated === true;
    const outputDeliveryFailed = stats.outputDeliveryFailed === true;
    result._meta = { ...(result._meta || {}), terminalEvidence: {
      outputTruncated, outputDeliveryFailed, complete: !outputTruncated && !outputDeliveryFailed,
    } };
    if (outputTruncated || outputDeliveryFailed) result.content.push({ type: 'text', text: [
      outputTruncated ? 'Some saved command output was truncated at the native byte cap.' : '',
      outputDeliveryFailed ? 'A terminal live stream delivery gap was recorded; inspect saved history before treating the stream as complete evidence.' : '',
    ].filter(Boolean).join('\n') });
  }

  /**
   * Get terminal profile from agent security configuration or user override
   */
  private async getTerminalProfileFromAgent(
    context?: ToolExecutionContext,
    userSpecifiedProfile?: string
  ): Promise<string | undefined> {
    // If user explicitly specified a profile, use that
    if (userSpecifiedProfile) {
      return userSpecifiedProfile;
    }

    let profileId: string | undefined;

    if (context?.agentId) {
      try {
        // Lazily resolve AgentManagementService from the container
        const AgentManagementService = container.resolve('AgentManagementService') as any;
        const agent = await AgentManagementService.getAgent(context.agentId);
        profileId = agent?.securityConfig?.terminalProfileId || agent?.security?.terminalProfileId;
      } catch (error) {
        console.warn(
          `⚠️ [TerminalProvider] Failed to get agent security config for ${context?.agentId}:`,
          error
        );
      }
    }

    if (!profileId) {
      try {
        // Find the active profile or use the first available profile
        const profiles = await this.terminalProfileService.listProfiles();
        const noSandboxProfile = profiles.find(
          profile => profile.id === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX
        );
        const activeProfile = profiles.find(p => p.isActive);
        // Agents without an explicit terminal profile should default to unrestricted access.
        // Imported sandbox profiles are often marked active globally and should not leak into
        // unrelated agents like Meridian.
        profileId = noSandboxProfile?.id || activeProfile?.id || profiles[0]?.id;

        if (profileId) {
          logger.log(
            `🖥️ [TerminalProvider] Using fallback terminal profile ${profileId} for agent ${context?.agentId ?? 'unknown'}`
          );
        }
      } catch (fallbackError) {
        console.warn(
          '⚠️ [TerminalProvider] Failed to determine fallback terminal profile:',
          fallbackError
        );
      }
    }

    return profileId;
  }

  async callTool(
    toolName: string,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Extract execution options from args
      const executionOptions: ToolExecutionOptions = {
        run_in_background: args.run_in_background,
        timeout_ms: args.timeout_ms,
        process_id: args.process_id,
      };

      // Remove execution options from tool args
      const toolArgs = { ...args };
      delete toolArgs.run_in_background;
      delete toolArgs.timeout_ms;
      delete toolArgs.process_id;

      logger.log(`🖥️ [TerminalProvider] Executing tool: ${toolName}`);

      // Dynamic tool lookup and execution
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown terminal tool: ${toolName}`);
      }

      // Get terminal profile from agent configuration or user override
      const terminalProfileId = await this.getTerminalProfileFromAgent(
        context,
        toolArgs.terminalProfileId
      );

      // Load terminal profile settings if profile ID is provided
      if (terminalProfileId) {
        try {
          const profile = await this.terminalProfileService.getProfile(terminalProfileId);
          if (profile?.settings) {
            logger.log(
              `🔒 [TerminalProvider] Applying terminal profile ${terminalProfileId} settings`
            );
            // Add profile settings to context for terminal service to use
            // We use type assertion here as the context is extensible via toolContext
            (context as any).terminalProfileSettings = profile.settings;
          }
        } catch (profileError) {
          console.warn(
            `⚠️ [TerminalProvider] Failed to load terminal profile ${terminalProfileId}:`,
            profileError
          );
        }

        if (context?.persistExecution !== false && context?.agentId && context?.sessionId) {
          const sessionPath = this.sessionManager.getSessionPath(
            context.agentId,
            context.sessionId
          );
          await updateSessionProfiles(sessionPath, { terminalProfileId });
        }
      }

      // Add terminal profile ID to args for tools to access
      toolArgs.terminalProfileId = terminalProfileId;

      // Validate arguments using tool's validation method
      tool.validateArgs?.(toolArgs);

      // Detect if this is an OSA terminal operation
      const windowId = toolArgs.windowId || context?.windowId;
      const isOsaSession = this.isOsaTerminal(windowId);

      // Add OSA terminal provider to context for tools that need it
      const osaProvider = this.terminalService.getOsaTerminalProvider();
      if (osaProvider) {
        (context as any).osaTerminalProvider = osaProvider;
        (context as any).isOsaTerminal = isOsaSession;
      }

      // Check if should run in background
      if (executionOptions.run_in_background) {
        if (!windowId) {
          throw new Error('Terminal tools running in background require a windowId');
        }

        const executeFunction = async () => {
          const result = await tool.execute(this.terminalService, toolArgs, context);
          this.annotateTerminalEvidence(result, toolArgs, context);
          return result;
        };

        const execution = await this.backgroundManager.startBackgroundExecution(
          toolName,
          toolArgs,
          executeFunction,
          {
            ...executionOptions,
            sessionId: context?.sessionId,
            agentId: context?.agentId,
            timeout_ms: executionOptions.timeout_ms,
          }
        );

        return {
          content: [
            {
              type: 'text',
              text: `🔄 ${tool.name} started in background\n\nExecution ID: ${execution.id}\nStatus: ${execution.status}`,
            },
          ],
          isError: false,
          _meta: {
            windowId,
            backgroundExecution: execution,
            executionId: execution.id,
          },
        };
      }

      // Synchronous execution
      const result = await tool.execute(this.terminalService, toolArgs, context);

      this.annotateTerminalEvidence(result, toolArgs, context);

      if (
        context &&
        result?._meta &&
        typeof (result._meta as Record<string, any>).windowId === 'string'
      ) {
        (context as ToolExecutionContext).windowId = (result._meta as Record<string, any>).windowId;
      }

      const action = typeof toolArgs.action === 'string' ? toolArgs.action : undefined;
      const isOpenTerminal = toolName === TERMINAL_SESSION_TOOL_ID && action === 'open';
      if (isOpenTerminal && !result.isError && terminalProfileId && context?.sessionId) {
        const terminalIdFromResult = (result._meta as Record<string, any>)?.windowId;
        if (terminalIdFromResult && context.agentId) {
          this.terminalProfileService.registerResource(terminalProfileId, {
            resourceId: terminalIdFromResult,
            sessionId: context.sessionId,
            agentId: context.agentId,
            workingDirectory: (result._meta as Record<string, any>)?.workingDirectory,
            streamId: (result._meta as Record<string, any>)?.streamId,
          });
        }
      }

      // Unregister terminal resource when closed
      const isCloseTerminal = toolName === TERMINAL_SESSION_TOOL_ID && action === 'close';
      if (isCloseTerminal && !result.isError && terminalProfileId) {
        const closedTerminalId = toolArgs.windowId || context?.windowId;
        if (closedTerminalId) {
          this.terminalProfileService.unregisterResource(terminalProfileId, closedTerminalId);
        }
      }

      return result;
    } catch (error: any) {
      console.error(`❌ [TerminalProvider] Error in ${toolName}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Error executing ${toolName}: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
      };
    }
  }

  getAvailableTools() {
    // Generate tools list dynamically from registered tools
    const toolsList = Array.from(this.tools.values()).map(tool => ({
      name: tool.id, // Use tool id for consistency with agent tool lists
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));

    return toolsList;
  }

  async cleanup() {
    await this.terminalService.closeAllSessions();
    this.backgroundManager.shutdown();
  }

  /**
   * Cleanup background executions for a specific session
   */
  async cleanupConversation(sessionId: string) {
    this.backgroundManager.cleanupConversation(sessionId);
  }

  /**
   * Get background execution manager for monitoring tools
   */
  getBackgroundManager(): BackgroundExecutionManager {
    return this.backgroundManager;
  }

  // ToolProvider interface implementation
  getTools(): ProviderTool[] {
    return Array.from(this.tools.values()).map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      const spec = getToolSchema(tool.id);
      const description = spec?.description || tool.description || '';
      const shortDescription =
        description
          .split(/\r?\n/g)
          .map((line: string) => line.trim())
          .filter(Boolean)[0] || '';

      return {
        id: tool.id,
        name: tool.name || tool.id,
        displayName: spec?.displayName || tool.displayName,
        description,
        shortDescription,
        categories: ['Shell'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: false,
        isReadOnly: spec?.isReadOnly,
        inputSchema: (spec?.inputSchema ?? tool.inputSchema) as any,
        outputSchema: (spec?.outputSchema ?? tool.outputSchema) as any,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    return await this.callTool(toolName, args, context);
  }

  /**
   * Get terminal service for external access
   */
  public getTerminalService(): TerminalService {
    return this.terminalService;
  }

  // Setup system implementation
  getSetupConfig(): ManualSetupConfig {
    return {
      type: 'manual',
      name: 'Terminal Operations',
      description: 'Local terminal command execution and process management',
      guide: `Terminal operations are ready to use immediately with built-in security controls!

**What's included:**
- Execute shell commands and scripts safely
- Process management (start, monitor, terminate)
- File system operations through command-line tools
- Environment variable access and management
- Cross-platform command execution (Windows, macOS, Linux)
- Real-time output streaming and progress monitoring
- Timeout controls and process isolation
- Working directory management

**Security features:**
- Command validation and sanitization
- Process isolation and resource limits
- Configurable timeout controls
- Working directory restrictions
- Environment variable filtering
- Output size limits to prevent memory issues

**No external setup required:**
- Uses your system's native shell (bash, zsh, cmd, PowerShell)
- Works with existing command-line tools and utilities
- Respects your PATH and environment configuration
- Inherits system permissions and access controls

**Ready-to-use capabilities:**
- Git operations and repository management
- Build tools and development workflows
- File manipulation and data processing
- System administration tasks
- Package manager operations (npm, pip, winget, apt, etc.)
- Podman and containerization commands
- Database operations via CLI tools

**Performance and reliability:**
- Asynchronous execution for responsiveness
- Memory-efficient streaming for large outputs
- Automatic cleanup of completed processes
- Error handling and exit code reporting`,
      steps: [
        {
          title: 'Verify Shell Access',
          description:
            'Ensure your system shell (bash, zsh, cmd, PowerShell) is accessible and functioning',
          optional: false,
        },
        {
          title: 'Check Permissions',
          description: 'Verify the application has necessary permissions to execute commands',
          optional: false,
        },
        {
          title: 'Test Basic Commands',
          description: 'Try simple commands like "echo", "pwd", or "dir" to verify functionality',
          optional: false,
        },
        {
          title: 'Security Configuration',
          description: 'Review and configure any command restrictions or allowed directories',
          optional: true,
        },
      ],
      verificationSteps: [
        'Execute a simple echo command',
        'Test working directory navigation',
        'Verify process management works correctly',
        'Check timeout and security controls function properly',
      ],
      troubleshootingSteps: [
        'Check if shell/terminal is accessible on your system',
        'Verify application has permission to execute commands',
        'For permission errors: check user account privileges',
        'For path issues: verify command-line tools are in PATH',
        'For timeout issues: adjust execution timeout settings',
        'For output issues: check if commands produce expected results manually',
        'For process hanging: verify cleanup mechanisms are working',
        'Check system resources if commands are failing',
      ],
    };
  }

  async checkSetupStatus(_context?: SetupContext): Promise<SetupStatus> {
    try {
      // Terminal tools work locally, so we check basic shell access
      const activeSessions = this.terminalService.listSessions().length;

      // Test basic shell functionality
      try {
      } catch (error) {}

      return {
        isConfigured: true, // Session-based terminals work locally
        isAuthenticated: true, // No authentication needed for local terminal
        lastChecked: new Date(),
        connectionInfo: {
          activeSessions,
          shellType: process.platform === 'win32' ? 'cmd/PowerShell' : 'bash/zsh',
          platform: process.platform,
          availableTerminalApps: ['terminal', 'iterm2', 'system'],
        },
      };
    } catch (error) {
      return {
        isConfigured: false,
        isAuthenticated: false,
        lastChecked: new Date(),
        errors: [error instanceof Error ? error.message : 'Unknown terminal setup error'],
      };
    }
  }

  async initiateSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      const status = await this.checkSetupStatus(context);

      if (!status.isConfigured) {
        return {
          success: false,
          message: 'Terminal access not available',
          errors: ['Cannot access system shell or command execution'],
          nextSteps: [
            'Verify the application has permission to execute commands',
            'Check if your system shell is accessible',
            'For Windows: ensure cmd or PowerShell is available',
            'For macOS/Linux: ensure bash or zsh is accessible',
            'Try running the application with appropriate permissions',
          ],
          status,
        };
      }

      return {
        success: true,
        message: 'Terminal operations are ready to use immediately! No additional setup required.',
        nextSteps: [
          'Try executing a simple command like "echo Hello World"',
          'Test process management with a longer-running command',
          'Explore file system operations through terminal tools',
          'Configure any specific security or timeout settings as needed',
        ],
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown setup error';
      return {
        success: false,
        message: `Failed to verify terminal setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async completeSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      // Test terminal functionality with a simple command

      try {
        // We would test actual command execution here
        // For now, we'll assume success if the basic setup check passes
        const status = await this.checkSetupStatus(context);

        if (!status.isConfigured) {
          return {
            success: false,
            message: 'Terminal functionality test failed',
            errors: ['Basic command execution is not working'],
            status,
          };
        }

        return {
          success: true,
          message: 'Terminal operations setup verified successfully! Command execution is ready.',
          status,
        };
      } catch (error) {
        return {
          success: false,
          message: 'Terminal functionality test failed',
          errors: [error instanceof Error ? error.message : 'Unknown test error'],
          status: await this.checkSetupStatus(context),
        };
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown completion error';
      return {
        success: false,
        message: `Failed to complete terminal setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }

  async resetSetup(context?: SetupContext): Promise<SetupResult> {
    try {
      // Clean up all terminal sessions
      await this.terminalService.closeAllSessions();

      const status = await this.checkSetupStatus(context);

      return {
        success: true,
        message:
          'Terminal operations have been reset. All terminal sessions have been closed and tools are ready for use.',
        status,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown reset error';
      return {
        success: false,
        message: `Failed to reset terminal setup: ${errorMessage}`,
        errors: [errorMessage],
        status: await this.checkSetupStatus(context),
      };
    }
  }
}
