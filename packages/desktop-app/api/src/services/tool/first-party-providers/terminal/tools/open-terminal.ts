import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { SessionManager } from '../../../../core/session-manager';
import { TerminalService } from '../../../../core/terminal-service';
import { TerminalProfileService } from '../../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-service';
import { annotateTerminalToolResult, applyTerminalReasonMetadata } from './terminal-tool-utils';

@singleton()
export class OpenTerminalTool {
  constructor(
    @inject('TerminalProfileService') private terminalProfileService: TerminalProfileService,
    @inject('SessionManager') private sessionManager: SessionManager
  ) {}
  get name(): string {
    return 'p1_terminal_open_terminal';
  }

  get id(): string {
    return 'p1_terminal_open_terminal';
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
        reason: {
          type: 'string',
          description:
            'Brief explanation for why this terminal is being opened (e.g., "start build", "new debugging session"). Displayed in the live stream footer.',
        },
      },
      required: ['reason'],
    };
  }

  validateArgs(args: any): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object and include a reason.');
    }
    if (typeof args.reason !== 'string' || !args.reason.trim()) {
      throw new Error('reason is required and must be a non-empty string.');
    }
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
      const reason = (args.reason as string).trim();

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
          _meta: {
            toolName: 'open_terminal',
            reason,
            toolReason: reason,
            action: 'open_terminal',
          },
        };
      }

      // Extract browserProfile from agent tool context security settings
      const browserProfile = context?.toolContext?.securitySettings?.browserProfile;
      console.log(`🔍 [OpenTerminalTool] Browser profile from agent context:`, browserProfile);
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
        // if (securitySettings.workingDirectory && !resolvedWorkingDirectory) {
        //   console.log(
        //     `🔍 [OpenTerminalTool] Using working directory from profile: ${securitySettings.workingDirectory}`
        //   );
        //   securityOptions.workingDirectory = securitySettings.workingDirectory;
        // }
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
            securityOptions.workingDirectory = resolvedWorkingDirectory;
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
**Created:** ${session.createdAt.toISOString()}
**Execution Mode:** ${session.executionMode}

**Reason:** ${reason}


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
          browserProfile: browserProfile, // Include browserProfile from agent context for security section display
          action: 'open_terminal',
          reason,
          toolReason: reason,
        },
      };

      applyTerminalReasonMetadata(baseResult, reason, 'open_terminal');

      const augmentedResult = augmentResultWithTerminalHistory(
        baseResult,
        session.sessionId,
        session.terminalId,
        context?.agentId
      );

      await annotateTerminalToolResult({
        agentId: context?.agentId ?? session.agentId,
        sessionId: session.sessionId,
        terminalId: session.terminalId,
        toolResult: augmentedResult,
        loggerPrefix: 'OpenTerminalTool',
      });

      return augmentedResult;
    } catch (error: any) {
      console.error(`❌ [OpenTerminalTool] Error creating terminal session:`, error);
      const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';

      const errorResult: CallToolResult = {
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
          action: 'open_terminal',
          reason,
          toolReason: reason,
        },
      };

      applyTerminalReasonMetadata(errorResult, reason, 'open_terminal');
      return errorResult;
    }
  }
}
