import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal-service';
import {
  augmentResultWithTerminalHistory,
  buildTerminalHistoryPaths,
} from '../terminal-history-service';
import type { DesktopService } from '../../../../core/desktop-service';
import { annotateTerminalToolResult, applyTerminalReasonMetadata } from './terminal-tool-utils';

/**
 * Snapshot tool - captures complete terminal session state for flow recreation
 */
export class TerminalSnapshotTool {
  constructor(_desktopService?: DesktopService) {
    // Visible terminals are deprecated; DesktopService retained for backwards compatibility.
    void _desktopService;
  }
  get name(): string {
    return 'p1_terminal_terminal_snapshot';
  }

  get id(): string {
    return 'p1_terminal_terminal_snapshot';
  }

  get description(): string {
    return 'Capture a complete snapshot of the terminal session state including command history, terminal buffer content, environment variables, and working directory. Use this to create a comprehensive checkpoint for recreating terminal sessions, debugging, or sharing complete terminal context. This captures everything not automatically saved by other tools.';
  }

  get shortDescription(): string {
    return 'Capture complete terminal session snapshot';
  }

  get categories(): string[] {
    return ['Terminal', 'Debugging', 'Session Management'];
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
            'Brief explanation of what this snapshot captures (e.g., "Before build", "After deployment"). Displayed in the live stream footer.',
        },
        description: {
          type: 'string',
          description:
            'Optional description of what this snapshot captures (e.g., "Before build", "After deployment")',
        },
        terminal_id: {
          type: 'string',
          description:
            'Optional terminal ID to snapshot. Defaults to the most recently used terminal for this session context.',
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
    if (args?.terminal_id !== undefined && typeof args.terminal_id !== 'string') {
      throw new Error('terminal_id must be a string when provided.');
    }
    if (args?.terminal_id && !args.terminal_id.trim()) {
      throw new Error('terminal_id cannot be empty.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: any
  ): Promise<CallToolResult> {
    let sessionId: string | undefined;
    let terminalId: string | undefined;
    let reason = '';

    try {
      this.validateArgs(args);
      reason = (args.reason as string).trim();

      const conversationSessionId = context?.sessionId?.trim();
      const requestedTerminalId =
        typeof args.terminal_id === 'string' && args.terminal_id.trim().length > 0
          ? args.terminal_id.trim()
          : undefined;
      terminalId = requestedTerminalId;

      if (!terminalId && context?.terminalId) {
        const trimmedContextTerminal = context.terminalId.trim();
        if (trimmedContextTerminal.length > 0) {
          terminalId = trimmedContextTerminal;
        }
      }

      if (!terminalId && conversationSessionId) {
        terminalId = terminalService.getLatestTerminalId(conversationSessionId);
      }

      if (!terminalId) {
        const missingResult: CallToolResult = {
          content: [
            {
              type: 'text',
              text: 'terminal_id is required. Call `open_terminal` first or pass the terminal id explicitly.',
            },
          ],
          isError: true,
          _meta: {
            action: 'terminal_snapshot',
            reason,
            toolReason: reason,
            toolName: 'terminal_snapshot',
          },
        };
        applyTerminalReasonMetadata(missingResult, reason, 'terminal_snapshot');
        return missingResult;
      }

      sessionId = conversationSessionId ?? terminalId;

      const { description } = args;

      console.log(
        `📸 [TerminalSnapshot] Creating comprehensive snapshot for session ${sessionId} (terminal ${terminalId})`
      );
      if (description) {
        console.log(`📝 [TerminalSnapshot] Description: ${description}`);
      }

      // Get or create the terminal session
      let session = terminalService.getSession(terminalId);
      const needsRecovery = !session || !session.isActive;

      if (needsRecovery) {
        const reason = !session ? 'not found' : 'inactive (PTY exited)';
        console.log(
          `📸 [TerminalSnapshot] Terminal ${terminalId} ${reason}, creating new session automatically`
        );

        // Auto-create session using terminal profile settings from context
        const securityOptions: any = { terminalId };

        // Use terminal profile settings if available (loaded by terminal-provider)
        const terminalProfileSettings = (context as any)?.terminalProfileSettings;
        if (terminalProfileSettings?.securitySettings) {
          console.log(
            `🔒 [TerminalSnapshot] Using terminal profile settings for auto-created session`
          );
          const profileSecurity = terminalProfileSettings.securitySettings;

          if (profileSecurity.executionMode) {
            securityOptions.executionMode = profileSecurity.executionMode;
          }
          if (profileSecurity.containerRuntime) {
            securityOptions.containerRuntime = profileSecurity.containerRuntime;
          }
          if (Array.isArray(profileSecurity.allowedCommands)) {
            securityOptions.allowedCommands = [...profileSecurity.allowedCommands];
          }
          if (Array.isArray(profileSecurity.allowedReadDirectories)) {
            securityOptions.allowedReadDirectories = [...profileSecurity.allowedReadDirectories];
          }
          if (Array.isArray(profileSecurity.allowedWriteDirectories)) {
            securityOptions.allowedWriteDirectories = [...profileSecurity.allowedWriteDirectories];
          }
          if (profileSecurity.environmentVariables) {
            securityOptions.environmentVariables = { ...profileSecurity.environmentVariables };
          }
        }

        // Also inherit any security settings from tool context (may override profile)
        if (context?.toolContext?.securitySettings) {
          const securitySettings = context.toolContext.securitySettings;
          if (Array.isArray(securitySettings.allowedCommands)) {
            securityOptions.allowedCommands = [...securitySettings.allowedCommands];
          }
          if (Array.isArray(securitySettings.allowedReadDirectories)) {
            securityOptions.allowedReadDirectories = [...securitySettings.allowedReadDirectories];
          }
          if (Array.isArray(securitySettings.allowedWriteDirectories)) {
            securityOptions.allowedWriteDirectories = [...securitySettings.allowedWriteDirectories];
          }
        }

        session = await terminalService.getOrCreateSession(
          sessionId,
          securityOptions,
          context?.agentId
        );
        console.log(
          `✅ [TerminalSnapshot] Auto-created terminal ${terminalId} with executionMode: ${securityOptions.executionMode || 'unrestricted'}`
        );
      }

      // Verify session was successfully created/recovered
      if (!session) {
        const sessionError: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `**Failed to Create Terminal Session**

Unable to create or recover terminal session \`${sessionId}\` (terminal \`${terminalId}\`).

Please check the terminal service logs for more details.`,
            },
          ],
          isError: true,
          _meta: {
            error: 'Session creation failed',
            sessionId,
            terminalId,
            action: 'terminal_snapshot',
            reason,
            toolReason: reason,
          },
        };
        applyTerminalReasonMetadata(sessionError, reason, 'terminal_snapshot');
        return sessionError;
      }

      const snapshotTimestamp = new Date();
      const snapshotId = snapshotTimestamp.toISOString().replace(/[:.]/g, '-');

      const commandHistory = [...session.commandHistory];

      let terminalBuffer = '';
      if (session.headless) {
        terminalBuffer = commandHistory
          .map(entry => {
            let line = '';
            if (entry.command) {
              line += entry.command;
              if (entry.output) {
                line += `\n${entry.output}`;
              }
            }
            return line;
          })
          .filter(line => line.length > 0)
          .join('\n');
      } else {
        terminalBuffer = `Visible terminal session (tmux: aglit-terminal-${session.terminalId})\nUse 'view_terminal' with {"terminal_id": "${session.terminalId}"} to see live terminal output.\nThis snapshot captures command history and metadata only.`;
      }

      const sessionMetadata = {
        sessionId: session.sessionId,
        terminalId: session.terminalId,
        agentId: session.agentId,
        createdAt: session.createdAt.toISOString(),
        lastActivity: session.lastActivity.toISOString(),
        isActive: session.isActive,
        workingDirectory: session.workingDirectory,
        shell: session.shell,
        executionMode: session.executionMode,
        headless: session.headless,
        environmentVariables: session.environmentVariables,
        commandCount: commandHistory.length,
      };

      const snapshotRecord = {
        id: snapshotId,
        createdAt: snapshotTimestamp.toISOString(),
        description: description || 'Manual terminal snapshot',
        session: sessionMetadata,
        commandHistory,
        terminalBuffer,
        stats: {
          commandCount: commandHistory.length,
          terminalBufferLength: terminalBuffer.length,
          environmentVariableCount: Object.keys(session.environmentVariables).length,
        },
      };

      await terminalService.saveTerminalSnapshot(session, snapshotId, snapshotRecord);

      const historyPaths = buildTerminalHistoryPaths(
        session.sessionId,
        session.terminalId,
        session.agentId
      );
      const storageNamespace = historyPaths.snapshotsDir;

      const content: any[] = [
        {
          type: 'text',
          text: `✅ **Terminal Snapshot Saved**

**Session**: ${session.sessionId}
**Terminal**: ${session.terminalId}
**Agent**: ${session.agentId || 'default'}
**Snapshot ID**: ${snapshotId}
**Storage Namespace**: \`${storageNamespace}\`

**Reason:** ${reason}

**Command History**: ${commandHistory.length} entries captured
**Terminal Buffer Size**: ${terminalBuffer.length} characters

Retrieve with:
- \`storageManager.get('${storageNamespace}', '${snapshotId}')\`
- \`storageManager.list('${storageNamespace}')\`

Use this snapshot as a comprehensive reference point for recreating terminal session state.`,
        },
      ];

      // Visible terminal screenshots are no longer supported; headless buffer is the source of truth.

      const baseResult: CallToolResult = {
        content,
        isError: false,
        _meta: {
          sessionId,
          terminalId: session.terminalId,
          snapshotId,
          storageNamespace,
          commandCount: commandHistory.length,
          terminalBufferLength: terminalBuffer.length,
          action: 'terminal_snapshot',
          reason,
          toolReason: reason,
        },
      };

      applyTerminalReasonMetadata(baseResult, reason, 'terminal_snapshot');

      const augmentedResult = augmentResultWithTerminalHistory(
        baseResult,
        session.sessionId,
        session.terminalId,
        session.agentId
      );

      await annotateTerminalToolResult({
        agentId: context?.agentId ?? session.agentId,
        sessionId: session.sessionId,
        terminalId: session.terminalId,
        toolResult: augmentedResult,
        loggerPrefix: 'TerminalSnapshotTool',
      });

      return augmentedResult;
    } catch (error: any) {
      console.error(`❌ [TerminalSnapshot] Error:`, error);

      const errorResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `**Snapshot Error**

**Error:** ${error.message}

**Common issues:**
- Session does not exist or is closed
- File system permissions
- Disk space issues

Use \`open_terminal\` to create a session or check session status with \`view_terminal\`.`,
          },
        ],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'terminal_snapshot',
          sessionId,
          terminalId,
          action: 'terminal_snapshot',
          reason,
          toolReason: reason,
        },
      };

      applyTerminalReasonMetadata(errorResult, reason, 'terminal_snapshot');
      return errorResult;
    }
  }
}
