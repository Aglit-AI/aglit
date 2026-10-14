import { CallToolResult, DEFAULT_TERMINAL_PROFILE_IDS } from '@aglit-ai/types';
import type { DesktopAutomationTerminalProvider } from '../../../../core/terminal/desktop-automation-terminal-provider';
import type {
  CommandHistoryEntry,
  TerminalSession,
} from '../../../../core/terminal/terminal-automation-service';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import type { TerminalEvent } from '../terminal-events';
import { augmentResultWithTerminalHistory } from '../terminal-history-service';
import { sanitizeTerminalPreview, trimTerminalTextForModel } from '../terminal-output-service';
import {
  annotateTerminalToolResult,
  applyTerminalReasonMetadata,
  buildWorkingDirectoryMetadata,
  extractReasonFromArgs,
  formatWorkingDirectoryForDisplay,
  TERMINAL_SESSION_TOOL_ID,
} from './terminal-tool-utils';

/**
 * Extended context that includes OSA terminal provider
 */
interface ExtendedToolContext extends ToolExecutionContext {
  osaTerminalProvider?: DesktopAutomationTerminalProvider;
  isOsaTerminal?: boolean;
}

const formatTerminalEvent = (event: TerminalEvent): string | null => {
  if (!event || !event.text) {
    return null;
  }

  const normalized = event.text.replace(/\r/g, '').trimEnd();
  if (!normalized) {
    return null;
  }

  if (event.type === 'command_input') {
    const lines = normalized.split('\n');
    return lines
      .map((line, index) => (index === 0 ? `> ${line}` : line))
      .join('\n')
      .trimEnd();
  }

  return normalized;
};

export class ViewTerminalTool {
  constructor() {}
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
    if (args?.windowId !== undefined && typeof args.windowId !== 'string') {
      throw new Error('windowId must be a string when provided.');
    }
    if (args?.windowId && !args.windowId.trim()) {
      throw new Error('windowId cannot be empty.');
    }
    if (args?.listSessions !== undefined && typeof args.listSessions !== 'boolean') {
      throw new Error('listSessions must be a boolean when provided.');
    }
    if (
      args?.terminalProfileId !== undefined &&
      (typeof args.terminalProfileId !== 'string' || !args.terminalProfileId.trim())
    ) {
      throw new Error('terminalProfileId must be a non-empty string when provided.');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    let reason = '';
    try {
      this.validateArgs(args);
      reason = extractReasonFromArgs(args);

      if (args.listSessions) {
        return this.listActiveSessions(terminalService, reason);
      }

      const conversationSessionId = context?.sessionId?.trim();
      const requestedTerminalId =
        typeof args.windowId === 'string' && args.windowId.trim().length > 0
          ? args.windowId.trim()
          : typeof args.windowId === 'number'
            ? String(args.windowId)
            : undefined;
      let windowId = requestedTerminalId;

      if (!windowId && context?.windowId) {
        const trimmedContextTerminal = context.windowId.trim();
        if (trimmedContextTerminal.length > 0) {
          windowId = trimmedContextTerminal;
        }
      }

      if (!windowId && conversationSessionId) {
        windowId = terminalService.getLatestTerminalId(conversationSessionId);
      }

      const terminalProfileId =
        typeof args?.terminalProfileId === 'string' && args.terminalProfileId.trim().length > 0
          ? args.terminalProfileId.trim()
          : undefined;
      const allowExternalTerminalListing =
        terminalProfileId === DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX;

      if (!windowId) {
        const missingTerminalResult: CallToolResult = {
          content: [
            {
              type: 'text',
              text: 'windowId is required. Call `p1_terminal` with `{"action":"open"}` first or pass the terminal id explicitly.',
            },
          ],
          isError: true,
          _meta: {
            toolName: 'terminal_session',
            action: 'view',
            reason,
            toolReason: reason,
            toolId: TERMINAL_SESSION_TOOL_ID,
          },
        };
        applyTerminalReasonMetadata(missingTerminalResult, reason, 'view', {
          toolId: TERMINAL_SESSION_TOOL_ID,
        });
        return missingTerminalResult;
      }

      // Check if this is an OSA (external) terminal session
      const extContext = context as ExtendedToolContext | undefined;
      const isOsaTerminal =
        extContext?.isOsaTerminal ||
        windowId.startsWith('osa-terminal-') ||
        windowId.startsWith('external-');

      if (isOsaTerminal && extContext?.osaTerminalProvider) {
        return this.viewOsaTerminal(
          extContext.osaTerminalProvider,
          windowId,
          reason,
          allowExternalTerminalListing,
          context
        );
      }

      const resolvedSessionId = conversationSessionId ?? windowId;

      let session = terminalService.getSession(windowId);
      if ((!session || !session.isActive) && context?.persistExecution !== false) {
        try {
          session = await terminalService.getOrCreateSession(
            resolvedSessionId,
            { ...(context as any)?.terminalProfileSettings?.securitySettings, windowId, profileId: args.terminalProfileId, nativeRegistryAdmission: (context as any)?.nativeRegistryTerminalAdmission },
            context?.agentId
          );
        } catch (recoveryError) {
          console.warn(
            `⚠️ [ViewTerminalTool] Unable to recover terminal ${windowId}:`,
            recoveryError
          );
        }
      }

      if (!session) {
        const notFoundResult: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `**Terminal Session Not Found**

Terminal ID \`${windowId}\` does not exist or has been closed.

**Available terminals:**
Use \`p1_terminal\` with \`{"action":"list"}\` to list terminal window IDs for this session.`,
            },
          ],
          isError: true,
          _meta: {
            error: 'Session not found',
            toolName: 'terminal_session',
            sessionId: resolvedSessionId,
            windowId,
            action: 'view',
            reason,
            toolReason: reason,
            toolId: TERMINAL_SESSION_TOOL_ID,
          },
        };
        applyTerminalReasonMetadata(notFoundResult, reason, 'view', {
          toolId: TERMINAL_SESSION_TOOL_ID,
        });
        return notFoundResult;
      }

      return this.captureTerminalOutput(
        terminalService,
        session,
        resolvedSessionId,
        windowId,
        reason,
        context
      );
    } catch (error: any) {
      console.error(`❌ [ViewTerminalTool] Error:`, error);

      const errorResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `**View Terminal Error**

**Error:** ${error.message}

**Common issues:**
- Session ID does not exist or has been closed
- Session output buffer has been cleared
- Tmux session has ended

Use \`p1_terminal\` with \`{"action":"list"}\` to list terminal window IDs for this session.`,
          },
        ],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'terminal_session',
          sessionId: context?.sessionId,
          windowId:
            typeof args?.windowId === 'string' && args.windowId.trim().length > 0
              ? args.windowId.trim()
              : context?.windowId,
          action: 'view',
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
        },
      };

      applyTerminalReasonMetadata(errorResult, reason, 'view', {
        toolId: TERMINAL_SESSION_TOOL_ID,
      });
      return errorResult;
    }
  }

  private listActiveSessions(terminalService: TerminalService, reason: string): CallToolResult {
    const sessions: TerminalSession[] = terminalService.listSessions();

    if (sessions.length === 0) {
      const emptyResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `**No Active Terminal Sessions**

No terminal sessions are currently running.

**To create a session:**
1. Use \`p1_terminal\` with \`{"action":"open"}\` to start a headless terminal stream
2. Use \`p1_terminal\` with \`{"action":"type"}\` to send commands (include \\n for Enter). For file edits, call \`p1_file\` with \`{"action":"write"}\`, \`{"action":"update"}\`, or \`{"action":"patch","patch":"*** Begin Patch..."}\`.
3. Check back here to view terminal output`,
          },
        ],
        isError: false,
        _meta: {
          toolName: 'terminal_session',
          action: 'list',
          sessionCount: 0,
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
        },
      };
      applyTerminalReasonMetadata(emptyResult, reason, 'list', {
        toolId: TERMINAL_SESSION_TOOL_ID,
      });
      return emptyResult;
    }

    const activeSessions = sessions.filter((s: TerminalSession) => s.isActive);
    const inactiveSessions = sessions.filter((s: TerminalSession) => !s.isActive);

    const sessionList = sessions
      .map((session: TerminalSession, index: number) => {
        const statusIcon = session.isActive ? '🟢' : '🔴';
        const statusText = session.isActive ? 'Active' : 'Inactive (Last state)';
        const modeIcon = '👤';
        const agentInfo = session.agentId ? ` (Agent: ${session.agentId})` : '';

        return `${index + 1}. ${statusIcon} **Session:** \`${session.sessionId}\` ${agentInfo}
   - Terminal ID: \`${session.windowId}\`
   - Status: ${statusText}
   - Mode: ${modeIcon} Headless | Execution: ${session.executionMode}
   - Directory: \`${session.workingDirectory}\`
   - Created: ${session.createdAt.toISOString()}
   - Last Activity: ${session.lastActivity.toISOString()}`;
      })
      .join('\n\n');

    const heading =
      activeSessions.length === sessions.length
        ? `**Active Terminal Sessions** (${sessions.length})`
        : `**Terminal Sessions** (${activeSessions.length} active, ${inactiveSessions.length} inactive)`;

    const sessionsResult: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `${heading}

${sessionList}

**To view terminal output:**
Use \`p1_terminal\` with \`{"action":"view","windowId":"<terminal-id>"}\` to pull the latest headless stream snapshot.

**Note:**
- Inactive sessions show their last state before closing.

**Legend:**
🟢 Active | 🔴 Inactive | 👤 Headless`,
        },
      ],
      isError: false,
      _meta: {
        toolName: 'terminal_session',
        action: 'list',
        sessionCount: sessions.length,
        sessions: sessions.map((s: TerminalSession) => ({
          sessionId: s.sessionId,
          windowId: s.windowId,
          isActive: s.isActive,
          agentId: s.agentId,
          headless: s.headless,
        })),
        reason,
        toolReason: reason,
        toolId: TERMINAL_SESSION_TOOL_ID,
      },
    };
    applyTerminalReasonMetadata(sessionsResult, reason, 'list', {
      toolId: TERMINAL_SESSION_TOOL_ID,
    });
    return sessionsResult;
  }

  private async captureTerminalOutput(
    terminalService: TerminalService,
    session: TerminalSession,
    sessionId: string,
    windowId: string,
    reason: string,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!session.headless) {
      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `**Visible Terminal Unsupported**

Session ID \`${sessionId}\` | Terminal ID \`${windowId}\` was marked as visible, but visible terminals are no longer supported.

The headless stream remains the source of truth. Please recreate the session with the updated tooling if you need fresh output.`,
          },
        ],
        isError: false,
        _meta: {
          toolName: 'terminal_session',
          sessionId,
          windowId,
          headless: session.headless,
          captureSource: 'deprecated-visible-mode',
        },
      };

      return this.finalizeTerminalResult(
        baseResult,
        sessionId,
        session.windowId,
        session.agentId,
        reason,
        context
      );
    }

    const events = session.eventHistory ?? [];
    const history = session.commandHistory ?? [];

    const loadBacklogSnapshot = async (): Promise<string> => {
      // Prefer in-memory backlog when available so we avoid disk reads.
      const liveBacklog = terminalService.getTerminalBacklog(session.windowId);
      if (liveBacklog && liveBacklog.trim().length > 0) {
        return liveBacklog;
      }

      if (!session.sessionId) {
        return '';
      }

      try {
        return await terminalService.getTerminalBacklogSnapshot(
          session.windowId,
          session.sessionId,
          session.agentId
        );
      } catch (snapshotError) {
        console.warn(
          `⚠️ [ViewTerminalTool] Failed to load backlog snapshot for ${session.windowId}:`,
          snapshotError
        );
        return '';
      }
    };

    const isFirstView =
      (session.lastDeliveredEventIndex ?? 0) === 0 &&
      (session.lastDeliveredCommandIndex ?? 0) === 0;

    let previousEventIndex = session.lastDeliveredEventIndex ?? 0;
    if (previousEventIndex < 0 || previousEventIndex > events.length) {
      previousEventIndex = 0;
    }

    let previousHistoryIndex = session.lastDeliveredCommandIndex ?? 0;
    if (previousHistoryIndex < 0 || previousHistoryIndex > history.length) {
      previousHistoryIndex = 0;
    }

    const newEventSegments = events
      .slice(previousEventIndex)
      .map(event => formatTerminalEvent(event))
      .filter((segment): segment is string => Boolean(segment && segment.trim().length > 0));

    const newHistorySegments =
      history.length > previousHistoryIndex
        ? history
            .slice(previousHistoryIndex)
            .map((entry: CommandHistoryEntry) => {
              const segments: string[] = [];
              if (entry.command) {
                segments.push(entry.command.replace(/\r/g, ''));
              }
              if (entry.output) {
                segments.push(entry.output.trimEnd());
              }
              return segments.join('\n').trim();
            })
            .filter(segment => segment.length > 0)
        : [];

    const hasNewOutput = newEventSegments.length > 0 || newHistorySegments.length > 0;

    if (!hasNewOutput && history.length === 0 && !session.lastViewOutput) {
      const backlogSnapshot = (await loadBacklogSnapshot())?.trimEnd() ?? '';
      const sanitizedBacklog = sanitizeTerminalPreview(backlogSnapshot);
      const backlogHasMeaningfulOutput =
        sanitizedBacklog.length > 0 &&
        (sanitizedBacklog.includes('\n') || sanitizedBacklog.length > 120);

      if (backlogHasMeaningfulOutput) {
        const trimmedBacklog = trimTerminalTextForModel(sanitizedBacklog);
        const terminalBuffer = trimmedBacklog.text;
        session.lastViewOutput = terminalBuffer;

        session.lastDeliveredEventIndex = events.length;
        session.lastDeliveredCommandIndex = history.length;
        session.lastViewTimestamp = new Date();

        const backlogResult: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `**Headless Terminal Session (persisted backlog)**

Session ID \`${sessionId}\` | Terminal ID \`${windowId}\`
Working Directory: \`${formatWorkingDirectoryForDisplay(session.workingDirectory)}\`

The live command history was unavailable, so the persisted backlog has been replayed instead.

\`\`\`
${terminalBuffer || '(terminal is empty)'}
\`\`\`

_Source: persisted backlog_${trimmedBacklog.truncated ? '\n_Output truncated; use p1_terminal action="view" for later slices._' : ''}
`,
            },
          ],
          isError: false,
          _meta: {
            toolName: 'terminal_session',
            sessionId,
            windowId,
            headless: true,
            bufferEntries: 0,
            eventCount: events.length,
            bufferSize: sanitizedBacklog.length,
            bufferSource: 'backlog',
            delta: false,
            newBytes: terminalBuffer.length,
            outputTruncatedForChat: trimmedBacklog.truncated,
            originalOutputLength: trimmedBacklog.originalLength,
            result: {
              sessionId,
              windowId,
              workingDirectory: session.workingDirectory,
              processStatus: 'idle',
              output: terminalBuffer,
              outputSource: 'backlog',
            },
          },
        };

        return this.finalizeTerminalResult(
          backlogResult,
          sessionId,
          session.windowId,
          session.agentId,
          reason,
          context
        );
      }

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `**Headless Terminal Session**

Session ID \`${sessionId}\` | Terminal ID \`${windowId}\` is active but no commands have been executed yet.

Use \`p1_terminal\` with \`{"action":"type"}\` to send input (include \\n for Enter), or call \`p1_file\` with \`{"action":"write"}\`, \`{"action":"update"}\`, or \`{"action":"patch"}\` for file edits. Then re-run \`p1_terminal\` with \`{"action":"view","windowId":"${windowId}"}\`.`,
          },
        ],
        isError: false,
        _meta: {
          toolName: 'terminal_session',
          sessionId,
          windowId,
          headless: true,
          commandCount: 0,
          result: {
            sessionId,
            windowId,
            workingDirectory: session.workingDirectory,
            processStatus: 'idle',
          },
        },
      };

      return this.finalizeTerminalResult(
        baseResult,
        sessionId,
        session.windowId,
        session.agentId,
        reason,
        context
      );
    }

    if (!hasNewOutput) {
      const lastView = session.lastViewTimestamp
        ? session.lastViewTimestamp.toISOString()
        : 'just now';
      const isProcessRunning = !!session.activeCommandEntryId;
      const processStatus = isProcessRunning ? 'running' : 'idle';
      session.lastViewTimestamp = new Date();
      session.lastDeliveredEventIndex = events.length;
      session.lastDeliveredCommandIndex = history.length;

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `**Headless Terminal Session**

Session ID \`${sessionId}\` | Terminal ID \`${windowId}\`

No new terminal output has been produced since the last view (${lastView}).

Run another command or wait for more output before calling \`p1_terminal\` with \`{"action":"view","windowId":"${windowId}"}\` again.`,
          },
        ],
        isError: false,
        _meta: {
          toolName: 'terminal_session',
          sessionId,
          windowId,
          headless: true,
          bufferEntries: history.length,
          eventCount: events.length,
          bufferSource: 'delta',
          delta: true,
          newBytes: 0,
          processStatus,
          isProcessRunning,
          alternateScreenActive: session.alternateScreenActive || false,
          terminalTitle: session.terminalTitle,
          result: {
            sessionId,
            windowId,
            workingDirectory: session.workingDirectory,
            processStatus,
            output: session.lastViewOutput || '',
            outputUnchanged: true,
          },
        },
      };

      return this.finalizeTerminalResult(
        baseResult,
        sessionId,
        session.windowId,
        session.agentId,
        reason,
        context
      );
    }

    // Determine if a command is still running (no prompt returned yet)
    const isProcessRunning = !!session.activeCommandEntryId;
    const processStatus = isProcessRunning ? 'running' : 'idle';
    const eventBuffer = newEventSegments.join('\n').trimEnd();
    const historyBuffer = newHistorySegments.join('\n').trimEnd();

    let terminalBuffer = newEventSegments.length > 0 ? eventBuffer : historyBuffer;
    let bufferSource: 'events' | 'command-history' | 'backlog' =
      newEventSegments.length > 0 ? 'events' : 'command-history';

    if (!isProcessRunning) {
      const backlogSnapshot = (await loadBacklogSnapshot())?.trimEnd() ?? '';
      const sanitizedBacklog = sanitizeTerminalPreview(backlogSnapshot);
      const backlogHasMeaningfulOutput =
        sanitizedBacklog.length > 0 &&
        (sanitizedBacklog.includes('\n') || sanitizedBacklog.length > 120);
      const preferredNonBacklogLength = Math.max(eventBuffer.length, historyBuffer.length);
      const shouldPreferBacklog =
        backlogHasMeaningfulOutput &&
        isFirstView &&
        sanitizedBacklog.length > preferredNonBacklogLength + 80;

      if (shouldPreferBacklog) {
        terminalBuffer = sanitizedBacklog;
        bufferSource = 'backlog';
      } else if (historyBuffer.length > eventBuffer.length + 40) {
        terminalBuffer = historyBuffer;
        bufferSource = 'command-history';
      }
    }

    // Mark these buffers as delivered immediately so concurrent viewers do not re-read them.
    const nextEventIndex = events.length;
    const nextHistoryIndex = history.length;
    const viewTimestamp = new Date();
    session.lastDeliveredEventIndex = nextEventIndex;
    session.lastDeliveredCommandIndex = nextHistoryIndex;
    session.lastViewTimestamp = viewTimestamp;

    const fullTerminalBuffer = terminalBuffer;
    const trimmedOutput = trimTerminalTextForModel(terminalBuffer);
    session.lastViewOutput = trimmedOutput.text;

    // Build structured response
    const terminalState = {
      sessionId,
      windowId,
      workingDirectory: session.workingDirectory,
      status: session.isActive ? 'active' : 'inactive',
      executionMode: session.executionMode,
      // Process status - indicates if a command is still running
      processStatus,
      isProcessRunning,
      // Alternate screen mode (vim, emacs, less, htop, etc.)
      alternateScreenActive: session.alternateScreenActive || false,
      terminalTitle: session.terminalTitle || null,
      // Output info
      output: trimmedOutput.text || '',
      outputTruncatedForChat: trimmedOutput.truncated,
      originalOutputLength: trimmedOutput.originalLength,
      outputSource: bufferSource,
      isDelta: !isFirstView,
      bufferEntries: history.length,
      eventCount: events.length,
      timestamp: viewTimestamp.toISOString(),
    };

    // Add warning hint for alternate screen mode or running process
    let hint: string | null = null;
    if (isProcessRunning && !session.alternateScreenActive) {
      hint =
        '⚠️ A command is still running (e.g., dev server, watcher). Do NOT send additional commands until it completes or you stop it with Ctrl+C.';
    } else if (session.alternateScreenActive) {
      const app = session.terminalTitle?.toLowerCase() || '';
      if (app.includes('vim') || app.includes('nvim')) {
        hint =
          'Terminal is in vim. Press Escape then type :q! to quit without saving, or :wq to save and quit.';
      } else if (app.includes('emacs')) {
        hint = 'Terminal is in emacs. Press Ctrl+X then Ctrl+C to exit.';
      } else if (app.includes('nano')) {
        hint = 'Terminal is in nano. Press Ctrl+X to exit.';
      } else if (app.includes('less') || app.includes('man')) {
        hint = 'Terminal is in a pager. Press q to exit.';
      } else if (app.includes('htop') || app.includes('top')) {
        hint = 'Terminal is in htop/top. Press q to exit.';
      } else {
        hint =
          'Terminal is in alternate screen mode (full-screen app). Common exits: q, :q, Ctrl+C, Ctrl+X, Escape.';
      }
    }

    const workingDirectoryMeta = buildWorkingDirectoryMetadata(session.workingDirectory);

    const baseResult: CallToolResult = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ ...terminalState, hint }, null, 2),
        },
      ],
      isError: false,
      _meta: {
        toolName: 'terminal_session',
        sessionId,
        windowId,
        headless: true,
        bufferEntries: history.length,
        eventCount: events.length,
        bufferSize: fullTerminalBuffer.length,
        bufferSource,
        delta: !isFirstView,
        newBytes: terminalBuffer.length,
        processStatus,
        isProcessRunning,
        alternateScreenActive: session.alternateScreenActive || false,
        terminalTitle: session.terminalTitle,
        ...workingDirectoryMeta,
        result: { ...terminalState, hint },
      },
    };

    return this.finalizeTerminalResult(
      baseResult,
      sessionId,
      session.windowId,
      session.agentId,
      reason,
      context
    );
  }

  /**
   * View an OSA (external) terminal session
   */
  private async viewOsaTerminal(
    osaProvider: DesktopAutomationTerminalProvider,
    terminalIdOrSessionId: string,
    reason: string,
    allowExternalTerminalListing: boolean,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    // Find the session - could be sessionId or windowId
    let sessionInfo = osaProvider.getSessionInfo(terminalIdOrSessionId);

    // If not found by sessionId, try to find by windowId
    if (!sessionInfo) {
      const sessions = osaProvider.listSessions();
      sessionInfo = sessions.find(s => s.windowId === terminalIdOrSessionId) || null;
    }

    if (!sessionInfo) {
      // Terminal not found - list available OSA terminals
      let availableText = '';

      if (allowExternalTerminalListing) {
        const openTerminals = await osaProvider.listOpenTerminals();
        const osaSessions = osaProvider.listSessions();

        if (osaSessions.length > 0) {
          availableText = `\n\n**Attached OSA Sessions:**\n${osaSessions
            .map(s => `- \`${s.sessionId}\` (${s.terminalApp}: ${s.title || 'Untitled'})`)
            .join('\n')}`;
        }
        if (openTerminals.length > 0) {
          availableText += `\n\n**Open Terminal Windows (not attached):**\n${openTerminals
            .map(t => `- ${t.appName}: ${t.title || 'Untitled'} (window ${t.windowId})`)
            .join('\n')}`;
        }
      } else if (process.platform === 'darwin') {
        availableText =
          '\n\nExternal terminal listings are only available when the agent uses the **No Sandbox** terminal profile.';
      }

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `**OSA Terminal Not Found**

Terminal \`${terminalIdOrSessionId}\` is not an active OSA terminal session.

Use \`p1_terminal\` with \`{"action":"list"}\` to find available terminal window IDs, then attach with the appropriate tool.${availableText}`,
          },
        ],
        isError: true,
        _meta: {
          toolName: 'terminal_session',
          windowId: terminalIdOrSessionId,
          action: 'view',
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
          providerType: 'osa',
        },
      };
      applyTerminalReasonMetadata(result, reason, 'view', {
        toolId: TERMINAL_SESSION_TOOL_ID,
      });
      return result;
    }

    // Read terminal content
    const readResult = await osaProvider.readContent(sessionInfo.sessionId, {
      maxLines: 200,
    });

    if (!readResult.success) {
      const errorResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `**OSA Terminal Read Error**

Failed to read content from ${sessionInfo.terminalApp || 'terminal'} window.

**Error:** ${readResult.error}

**Possible causes:**
- Terminal window may have been closed
- Accessibility permissions may be required
- AppleScript may have timed out`,
          },
        ],
        isError: true,
        _meta: {
          toolName: 'terminal_session',
          sessionId: sessionInfo.sessionId,
          windowId: sessionInfo.windowId,
          action: 'view',
          reason,
          toolReason: reason,
          toolId: TERMINAL_SESSION_TOOL_ID,
          providerType: 'osa',
        },
      };
      applyTerminalReasonMetadata(errorResult, reason, 'view', {
        toolId: TERMINAL_SESSION_TOOL_ID,
      });
      return errorResult;
    }

    const content = readResult.content || '';
    const lineCount = readResult.lineCount || content.split('\n').length;
    const displayContent = content;

    const successResult: CallToolResult = {
      content: [
        {
          type: 'text',
          text: `**External Terminal (OSA)**

**App:** ${sessionInfo.terminalApp || 'Terminal'} | **Window:** ${sessionInfo.title || 'Untitled'}
**Session ID:** \`${sessionInfo.sessionId}\` | **Terminal ID:** \`${sessionInfo.windowId}\`

**Terminal Content** _(${lineCount} lines)_:

\`\`\`
${displayContent || '(terminal is empty)'}
\`\`\`

**Note:** This is a live external terminal. Use \`p1_terminal\` with \`{"action":"type"}\` to send keystrokes.`,
        },
      ],
      isError: false,
      _meta: {
        toolName: 'terminal_session',
        sessionId: sessionInfo.sessionId,
        windowId: sessionInfo.windowId,
        terminalApp: sessionInfo.terminalApp,
        windowTitle: sessionInfo.title,
        lineCount,
        contentSize: content.length,
        action: 'view',
        reason,
        toolReason: reason,
        toolId: TERMINAL_SESSION_TOOL_ID,
        providerType: 'osa',
      },
    };
    applyTerminalReasonMetadata(successResult, reason, 'view', {
      toolId: TERMINAL_SESSION_TOOL_ID,
    });
    return successResult;
  }

  private async finalizeTerminalResult(
    baseResult: CallToolResult,
    sessionId: string,
    windowId: string,
    sessionAgentId: string | undefined,
    reason: string,
    context?: ToolExecutionContext,
    action = 'view'
  ): Promise<CallToolResult> {
    applyTerminalReasonMetadata(baseResult, reason, action, {
      toolId: TERMINAL_SESSION_TOOL_ID,
      windowId,
    });

    const augmentedResult = augmentResultWithTerminalHistory(
      baseResult,
      sessionId,
      windowId,
      sessionAgentId
    );

    await annotateTerminalToolResult({
      agentId: context?.agentId ?? sessionAgentId,
      sessionId,
      windowId,
      toolResult: augmentedResult,
      loggerPrefix: 'ViewTerminalTool',
    });

    return augmentedResult;
  }
}
