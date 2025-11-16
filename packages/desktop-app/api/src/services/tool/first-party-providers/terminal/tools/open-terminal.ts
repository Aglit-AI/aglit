import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { TerminalService } from '../../../../core/terminal-service';
import { SessionManager } from '../../../../core/session-manager';
import { TerminalProfileService } from '../../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';

@singleton()
export class OpenTerminalTool {
  constructor(
    @inject('TerminalProfileService') private terminalProfileService: TerminalProfileService,
    @inject('SessionManager') private sessionManager: SessionManager
  ) {}
  get name(): string {
    return '1p_terminal_open_terminal';
  }

  get id(): string {
    return '1p_terminal_open_terminal';
  }

  get description(): string {
    return 'Create a new terminal session with a dedicated terminalId for command execution. Supports terminal app selection and profile-based security controls. Always capture the returned terminalId and pass it to other terminal tools when you want multiple terminals in the same conversation.';
  }

  get shortDescription(): string {
    return 'Open new terminal sessions';
  }

  get categories(): string[] {
    return ['Terminal'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        workingDirectory: {
          type: 'string',
          description:
            'Optional starting working directory. Defaults to home directory or terminal profile setting.',
        },
        headless: {
          type: 'boolean',
          description:
            'Deprecated. Visible terminals are no longer supported; the session will always run headless.',
          default: true,
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    if (args.headless !== undefined && typeof args.headless !== 'boolean') {
      throw new Error('headless must be a boolean');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      console.log(`🚀 [OpenTerminalTool] Creating terminal session with args:`, args);

      const sessionId = context?.sessionId;
      if (!sessionId) {
        return {
          content: [
            {
              type: 'text',
              text: 'sessionId is required in MCP context. This should be provided automatically by the MCP server.',
            },
          ],
          isError: true,
        };
      }

      // Extract browserProfile from agent tool context security settings
      const browserProfile = context?.toolContext?.securitySettings?.browserProfile;
      const requestedHeadless = args.headless ?? true;
      const headless = true;
      console.log(`🔍 [OpenTerminalTool] Browser profile from agent context:`, browserProfile);
      console.log(`🔍 [OpenTerminalTool] Requested headless mode:`, requestedHeadless);
      if (requestedHeadless === false) {
        console.log(
          'ℹ️ [OpenTerminalTool] Visible terminals are no longer supported. Falling back to headless stream.'
        );
      }

      // Create security options from the provided arguments
      // Terminal profile integration would be handled by the terminal service or agent context
      let resolvedWorkingDirectory: string | undefined;

      // First, try to resolve from session path (preferred default)
      if (context?.agentId && context?.sessionId) {
        try {
          resolvedWorkingDirectory = this.sessionManager.getSessionPath(
            context.agentId,
            context.sessionId
          );
          console.log(
            `🔍 [OpenTerminalTool] Resolved working directory from session path: ${resolvedWorkingDirectory}`
          );
        } catch (pathError) {
          console.warn(
            '⚠️ [OpenTerminalTool] Failed to resolve session working directory:',
            pathError
          );
        }
      }

      // Only override with explicit directory if provided AND not '.' (which means "use default")
      if (
        typeof args.workingDirectory === 'string' &&
        args.workingDirectory.trim().length > 0 &&
        args.workingDirectory !== '.'
      ) {
        resolvedWorkingDirectory = args.workingDirectory;
        console.log(
          `🔍 [OpenTerminalTool] Using explicit working directory from args: ${resolvedWorkingDirectory}`
        );
      }

      if (!resolvedWorkingDirectory) {
        console.warn(
          '⚠️ [OpenTerminalTool] No working directory resolved, terminal will use process.cwd()'
        );
      }

      const securityOptions: any = {
        workingDirectory: resolvedWorkingDirectory,
        environmentVariables: {},
        profileId: args.terminalProfileId,
      };

      // Use terminal profile settings from context if available (already loaded by terminal-provider)
      const terminalProfileSettings = (context as any)?.terminalProfileSettings;
      if (terminalProfileSettings?.securitySettings) {
        const securitySettings = terminalProfileSettings.securitySettings;
        if (securitySettings.executionMode) {
          securityOptions.executionMode = securitySettings.executionMode;
        }
        if (securitySettings.containerRuntime) {
          securityOptions.containerRuntime = securitySettings.containerRuntime;
        }
        if (securitySettings.allowedCommands) {
          securityOptions.allowedCommands = [...securitySettings.allowedCommands];
        }
        if (securitySettings.allowedReadDirectories) {
          securityOptions.allowedReadDirectories = [...securitySettings.allowedReadDirectories];
        }
        if (securitySettings.allowedWriteDirectories) {
          securityOptions.allowedWriteDirectories = [...securitySettings.allowedWriteDirectories];
        }
        if (securitySettings.environmentVariables) {
          securityOptions.environmentVariables = {
            ...securitySettings.environmentVariables,
            ...securityOptions.environmentVariables,
          };
        }
        if (securitySettings.portMappings) {
          securityOptions.portMappings = [...securitySettings.portMappings];
        }
        if (securitySettings.networkAccess) {
          securityOptions.networkAccess = securitySettings.networkAccess;
        }
        // IMPORTANT: Don't override workingDirectory if we already resolved it from session path
        // Profile workingDirectory should only be used if no explicit directory was provided
        if (securitySettings.workingDirectory && !resolvedWorkingDirectory) {
          console.log(
            `🔍 [OpenTerminalTool] Using working directory from profile: ${securitySettings.workingDirectory}`
          );
          securityOptions.workingDirectory = securitySettings.workingDirectory;
        }
      } else if (args.terminalProfileId) {
        // Fallback: load profile if not already in context
        try {
          const profile = await this.terminalProfileService.getProfile(args.terminalProfileId);
          const securitySettings = profile?.settings?.securitySettings;
          if (securitySettings) {
            if (securitySettings.executionMode) {
              securityOptions.executionMode = securitySettings.executionMode;
            }
            if (securitySettings.containerRuntime) {
              securityOptions.containerRuntime = securitySettings.containerRuntime;
            }
            if (securitySettings.allowedCommands) {
              securityOptions.allowedCommands = [...securitySettings.allowedCommands];
            }
            if (securitySettings.allowedReadDirectories) {
              securityOptions.allowedReadDirectories = [...securitySettings.allowedReadDirectories];
            }
            if (securitySettings.allowedWriteDirectories) {
              securityOptions.allowedWriteDirectories = [
                ...securitySettings.allowedWriteDirectories,
              ];
            }
            if (securitySettings.environmentVariables) {
              securityOptions.environmentVariables = {
                ...securitySettings.environmentVariables,
                ...securityOptions.environmentVariables,
              };
            }
            if (securitySettings.portMappings) {
              securityOptions.portMappings = [...securitySettings.portMappings];
            }
            if (securitySettings.networkAccess) {
              securityOptions.networkAccess = securitySettings.networkAccess;
            }
            // IMPORTANT: Don't override workingDirectory if we already resolved it from session path
            // Profile workingDirectory should only be used if no explicit directory was provided
            if (securitySettings.workingDirectory && !resolvedWorkingDirectory) {
              console.log(
                `🔍 [OpenTerminalTool] Using working directory from profile: ${securitySettings.workingDirectory}`
              );
              securityOptions.workingDirectory = securitySettings.workingDirectory;
            }
          }
        } catch (profileError) {
          console.warn(
            `⚠️ [OpenTerminalTool] Failed to load terminal profile ${args.terminalProfileId}:`,
            profileError
          );
        }
      }

      const terminalId =
        securityOptions.terminalId && typeof securityOptions.terminalId === 'string'
          ? securityOptions.terminalId.trim()
          : terminalService.generateTerminalId();
      securityOptions.terminalId = terminalId;

      const session = await terminalService.getOrCreateSession(
        sessionId,
        securityOptions,
        context?.agentId
      );

      // Wait for terminal to be fully active before returning (fixes race condition)
      const maxWaitMs = 3000; // Wait up to 3 seconds
      const startWait = Date.now();
      while (Date.now() - startWait < maxWaitMs) {
        if (terminalService.hasLiveSession(session.terminalId)) {
          console.log(`✅ [OpenTerminalTool] Terminal ${session.terminalId} is active and ready`);
          break;
        }
        // Wait 100ms before checking again
        await new Promise(resolve => setTimeout(resolve, 100));
      }

      // Final check after wait loop
      if (!terminalService.hasLiveSession(session.terminalId)) {
        console.warn(
          `⚠️ [OpenTerminalTool] Terminal ${session.terminalId} may not be fully active yet`
        );
      }

      // Flush terminal session backlog to ensure persistence after terminal creation
      const terminalSession = terminalService.getSession(session.terminalId);
      if (terminalSession) {
        await terminalService.flushSessionBacklog(terminalSession);
      }

      const availableApps = ['terminal', 'iterm2', 'system'];

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🆔 **Terminal Session ID:** \`${session.sessionId}\`
🆔 **Terminal ID:** \`${session.terminalId}\`

✅ Terminal session created successfully

**Shell:** ${session.shell}
**Working Directory:** ${session.workingDirectory}
**Headless Mode:** Always headless (visible terminals are no longer supported)
${requestedHeadless === false ? '⚠️ Requested a visible terminal, but only the in-app headless stream is available.\n' : ''}**Created:** ${session.createdAt.toISOString()}
**Execution Mode:** ${session.executionMode}

Use this terminal ID with other terminal tools:
- \`terminal_type\` - Send interactive keystrokes (arrow keys, tab, Ctrl+C, etc.)
- \`terminal_file_write\` - Overwrite an entire file with new content
- \`terminal_file_update\` - Replace specific lines inside an existing file
- \`view_terminal\` - View terminal history
- \`close_terminal\` - Close this terminal session

Available terminal apps on this system: ${availableApps.join(', ')}

💡 **Tip:** The terminal prompt and output will appear in the live stream below. Commands are executed immediately and output is shown in real-time.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId: session.sessionId,
          terminalId: session.terminalId,
          workingDirectory: session.workingDirectory,
          shell: session.shell,
          executionMode: session.executionMode,
          headless: headless,
          browserProfile: browserProfile, // Include browserProfile from agent context for security section display
          agentId: context?.agentId,
          terminalOpened: false,
        },
      };

      return augmentResultWithTerminalHistory(
        baseResult,
        session.sessionId,
        session.terminalId,
        context?.agentId
      );
    } catch (error: any) {
      console.error(`❌ [OpenTerminalTool] Error creating terminal session:`, error);

      return {
        content: [
          {
            type: 'text',
            text: `**Terminal Session Creation Error**

**Error:** ${error.message}

**Common issues:**
- Invalid terminal profile ID
- Insufficient permissions for working directory
- Shell not available on system
- Terminal app not installed

Please check your configuration and try again.`,
          },
        ],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'open_terminal',
          headless: true,
          browserProfile: context?.toolContext?.securitySettings?.browserProfile,
        },
      };
    }
  }
}
