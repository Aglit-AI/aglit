import { CallToolResult } from '@aglit-ai/types';
import os from 'os';
import { inject, singleton } from 'tsyringe';
import { SessionManager } from '../../../../core/session-manager';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-service';
import {
  annotateTerminalToolResult,
  applyTerminalReasonMetadata,
  buildWorkingDirectoryMetadata,
  extractReasonFromArgs,
  formatWorkingDirectoryForDisplay,
  TERMINAL_SESSION_TOOL_ID,
} from './terminal-tool-utils';

@singleton()
export class OpenTerminalTool {
  constructor(
    @inject('SessionManager') private sessionManager: SessionManager
  ) {}
  get name(): string {
    return TERMINAL_SESSION_TOOL_ID;
  }

  get id(): string {
    return TERMINAL_SESSION_TOOL_ID;
  }

  validateArgs(args: any): void {
    if (!args || typeof args !== 'object') {
      throw new Error('Arguments must be an object.');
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
      const toolStartMs = Date.now();
      this.validateArgs(args);

      console.log(`🚀 [OpenTerminalTool] Creating terminal session with args:`, args);
      const reason = extractReasonFromArgs(args);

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
            toolName: 'terminal_session',
            reason,
            toolReason: reason,
            action: 'open',
            toolId: TERMINAL_SESSION_TOOL_ID,
          },
        };
      }

      let resolvedWorkingDirectory: string | undefined;

      const requestedWorkingDirectory = (() => {
        const candidate =
          typeof args.workingDirectory === 'string'
            ? args.workingDirectory
            : typeof args.cwd === 'string'
              ? args.cwd
              : typeof args.path === 'string'
                ? args.path
                : '';
        const trimmed = candidate.trim();
        if (!trimmed) {
          return undefined;
        }
        if (trimmed === '~') {
          return os.homedir();
        }
        if (trimmed.startsWith('~/')) {
          return `${os.homedir()}${trimmed.slice(1)}`;
        }
        return trimmed;
      })();

      // Prefer an explicit working directory when provided, otherwise fall back
      // to the session path as the default terminal location.
      if (requestedWorkingDirectory) {
        resolvedWorkingDirectory = requestedWorkingDirectory;
        console.log(
          `🔍 [OpenTerminalTool] Using requested working directory: ${resolvedWorkingDirectory}`
        );
      } else if (context?.agentId && context?.sessionId) {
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

      const requestedWindowId =
        typeof args.windowId === 'string' && args.windowId.trim().length > 0
          ? args.windowId.trim()
          : undefined;

      if (!context) throw new Error('Terminal creation requires an authenticated registry context');
      const admission = await terminalService.admitRegistryTerminal(context);
      const securityOptions = {
        ...admission.securitySettings,
        workingDirectory: resolvedWorkingDirectory,
        displayName: args.name.trim(),
        profileId: admission.profileId,
        nativeRegistryAdmission: admission.receipt,
        ...(requestedWindowId ? { windowId: requestedWindowId } : {}),
      };

      const windowId =
        securityOptions.windowId && typeof securityOptions.windowId === 'string'
          ? securityOptions.windowId.trim()
          : terminalService.generateTerminalId();
      securityOptions.windowId = windowId;

      if (!context?.agentId) {
        console.warn(
          `⚠️ [OpenTerminalTool] Missing agentId in context - terminal frames may not be broadcast. sessionId=${sessionId}`
        );
      }

      const getOrCreateStartMs = Date.now();
      const session = await terminalService.getOrCreateSession(
        sessionId,
        securityOptions,
        context?.agentId
      );
      console.log('⏱️ [OpenTerminalTool] getOrCreateSession complete', {
        sessionId,
        windowId: session.windowId,
        durationMs: Date.now() - getOrCreateStartMs,
      });

      // A live PTY is not yet safe for input: the interactive shell still has to finish its
      // bootstrap and emit the first prompt/output chunk. Returning before that point lets an
      // immediate type action race shell initialization, which can duplicate the first command
      // character (`echo` -> `eecho`, `for` -> `ffor`).
      const maxWaitMs = 5000;
      const startWait = Date.now();
      let readyDetected = false;
      while (Date.now() - startWait < maxWaitMs) {
        if (
          terminalService.hasLiveSession(session.windowId) &&
          terminalService.hasInitialPtyOutput(session.windowId)
        ) {
          console.log(`✅ [OpenTerminalTool] Terminal ${session.windowId} is active and ready`);
          readyDetected = true;
          break;
        }
        // Wait 100ms before checking again
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      console.log('⏱️ [OpenTerminalTool] readiness wait complete', {
        sessionId,
        windowId: session.windowId,
        durationMs: Date.now() - startWait,
        readyDetected,
      });

      // Final check after wait loop
      if (!terminalService.hasLiveSession(session.windowId)) {
        throw new Error(`Terminal ${session.windowId} was created but no live PTY was attached.`);
      }
      if (!readyDetected) {
        throw new Error(
          `Terminal ${session.windowId} attached a PTY but did not emit initial shell output.`
        );
      }

      // Flush terminal session backlog to ensure persistence after terminal creation
      const terminalSession = terminalService.getSession(session.windowId);
      if (terminalSession) {
        const flushStartMs = Date.now();
        await terminalService.flushSessionBacklog(terminalSession);
        console.log('⏱️ [OpenTerminalTool] flushSessionBacklog complete', {
          sessionId,
          windowId: session.windowId,
          durationMs: Date.now() - flushStartMs,
        });
      }

      const availableApps = ['terminal', 'iterm2', 'system'];

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🆔 **Terminal Session ID:** \`${session.sessionId}\`
🆔 **Terminal ID:** \`${session.windowId}\`

✅ Terminal session created successfully

**Shell:** ${session.shell}
**Working Directory:** ${formatWorkingDirectoryForDisplay(session.workingDirectory)}
**Name:** ${session.displayName}
**Path Hint:** File paths resolve relative to this working directory. Prefer \`p1_file\` with \`action="patch"\` or \`action="update"\` for file edits; use \`action="write"\` only for new files or intentional full-file replacement.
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
          windowId: session.windowId,
          ...buildWorkingDirectoryMetadata(session.workingDirectory),
          shell: session.shell,
          executionMode: session.executionMode,
          displayName: session.displayName,
          browserProfile: browserProfile, // Include browserProfile from agent context for security section display
          action: 'open',
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
          // Structured result for UI rendering (matches P1TerminalSessionOutput schema)
          result: {
            windowId: session.windowId,
            sessionId: session.sessionId,
            shell: session.shell,
            workingDirectory: session.workingDirectory,
            executionMode: session.executionMode,
            displayName: session.displayName,
          },
        },
      };

      applyTerminalReasonMetadata(baseResult, reason, 'open', {
        toolId: TERMINAL_SESSION_TOOL_ID,
        displayName: session.displayName,
      });

      const augmentedResult = augmentResultWithTerminalHistory(
        baseResult,
        session.sessionId,
        session.windowId,
        context?.agentId
      );

      const annotateStartMs = Date.now();
      await annotateTerminalToolResult({
        agentId: context?.agentId ?? session.agentId,
        sessionId: session.sessionId,
        windowId: session.windowId,
        toolResult: augmentedResult,
        loggerPrefix: 'OpenTerminalTool',
      });
      console.log('⏱️ [OpenTerminalTool] annotateTerminalToolResult complete', {
        sessionId,
        windowId: session.windowId,
        durationMs: Date.now() - annotateStartMs,
        totalDurationMs: Date.now() - toolStartMs,
      });

      return augmentedResult;
    } catch (error: any) {
      console.error(`❌ [OpenTerminalTool] Error creating terminal session:`, error);
      const reason = extractReasonFromArgs(args);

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
          toolName: 'terminal_session',
          headless: true,
          browserProfile: context?.toolContext?.securitySettings?.browserProfile,
          action: 'open',
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
        },
      };

      applyTerminalReasonMetadata(errorResult, reason, 'open', {
        toolId: TERMINAL_SESSION_TOOL_ID,
      });
      return errorResult;
    }
  }
}
