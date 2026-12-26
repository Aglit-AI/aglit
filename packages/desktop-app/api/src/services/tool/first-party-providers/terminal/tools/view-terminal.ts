import { CallToolResult } from '@aglit-ai/types';
import type {
  CommandHistoryEntry,
  TerminalSession,
} from '../../../../core/terminal/terminal-automation-service';
import { TerminalService } from '../../../../core/terminal/terminal-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { formatTerminalEvent, type TerminalEvent } from '../terminal-events';
import { augmentResultWithTerminalHistory } from '../terminal-history-service';
import { sanitizeTerminalPreview, trimTerminalTextForModel } from '../terminal-output-service';
import { formatTerminalViewForModel } from './terminal-view-text';
import {
  annotateTerminalToolResult,
  applyTerminalReasonMetadata,
  buildWorkingDirectoryMetadata,
  extractReasonFromArgs,
  formatWorkingDirectoryForDisplay,
  TERMINAL_SESSION_TOOL_ID,
} from './terminal-tool-utils';

/** Keep below the Codex exec-cell yield so a full wait returns inside one cell. */
export const MAX_VIEW_WAIT_SECONDS = 120;
const VIEW_WAIT_POLL_MS = 250;
// Shell hooks can mark a just-typed command as running a moment late.
const VIEW_WAIT_IDLE_CONFIRM_MS = 750;

type ViewWaitOutcome = 'exited' | 'matched' | 'timeout' | 'cancelled' | 'closed';

/**
 * Bounded, cancellable wait for `view`. It only watches: the command keeps running
 * whatever the outcome, so a server or a hung process never holds the turn longer
 * than `seconds`, and a cancelled turn ends the wait at once.
 */
async function waitForTerminal(
  terminalService: TerminalService,
  windowId: string,
  seconds: number,
  waitFor: string | undefined,
  signal: AbortSignal | undefined
): Promise<{ outcome: ViewWaitOutcome; waitedMs: number }> {
  const startedAt = Date.now();
  const deadline = startedAt + seconds * 1000;
  const initialBacklog = terminalService.getTerminalBacklog(windowId);
  let idleSince: number | null = null;
  const finish = (outcome: ViewWaitOutcome) => ({ outcome, waitedMs: Date.now() - startedAt });
  for (;;) {
    if (signal?.aborted) return finish('cancelled');
    const session = terminalService.getSession(windowId);
    if (!session || !session.isActive) return finish('closed');
    if (waitFor) {
      // The running (or just finished) command's own output counts even if it was
      // printed before this view: a server usually reports ready before anyone looks.
      const history = session.commandHistory ?? [];
      const current = session.activeCommandEntryId
        ? history.find(entry => entry.id === session.activeCommandEntryId)
        : history[history.length - 1];
      const commandOutput = current?.rawOutput ?? current?.output ?? '';
      const backlog = terminalService.getTerminalBacklog(windowId);
      // A rotated backlog no longer starts with the snapshot; search its recent tail.
      const fresh = backlog.startsWith(initialBacklog)
        ? backlog.slice(initialBacklog.length)
        : backlog.slice(-65536);
      if (commandOutput.includes(waitFor) || fresh.includes(waitFor)) return finish('matched');
    }
    const now = Date.now();
    if (session.activeCommandEntryId) idleSince = null;
    else if (idleSince === null) idleSince = now;
    else if (now - idleSince >= VIEW_WAIT_IDLE_CONFIRM_MS) return finish('exited');
    if (now >= deadline) return finish('timeout');
    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, Math.min(VIEW_WAIT_POLL_MS, deadline - now));
      signal?.addEventListener('abort', done, { once: true });
    });
  }
}

const describeViewWait = (
  outcome: ViewWaitOutcome,
  waitedMs: number,
  waitFor: string | undefined
): string => {
  const waited = `${Math.round(waitedMs / 1000)}s`;
  switch (outcome) {
    case 'matched':
      return `Wait: "${waitFor}" appeared after ${waited}.`;
    case 'exited':
      return `Wait: the command finished after ${waited}.`;
    case 'cancelled':
      return `Wait: stopped after ${waited} because the turn was cancelled.`;
    case 'closed':
      return `Wait: the terminal closed after ${waited}.`;
    default:
      return `Wait: still running after ${waited}. The command was not stopped; view again with wait_seconds to keep waiting, or do other work.`;
  }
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
    if (args.lastLines !== undefined &&
        (!Number.isInteger(args.lastLines) || args.lastLines < 1 || args.lastLines > 50)) {
      throw new Error('lastLines must be an integer from 1 to 50.');
    }
    if (args?.listSessions !== undefined && typeof args.listSessions !== 'boolean') {
      throw new Error('listSessions must be a boolean when provided.');
    }
    if (
      args?.wait_seconds !== undefined &&
      (typeof args.wait_seconds !== 'number' || !Number.isFinite(args.wait_seconds) || args.wait_seconds < 1)
    ) {
      throw new Error(`wait_seconds must be a number from 1 to ${MAX_VIEW_WAIT_SECONDS}.`);
    }
    if (
      args?.wait_for !== undefined &&
      (typeof args.wait_for !== 'string' || !args.wait_for || args.wait_for.length > 200)
    ) {
      throw new Error('wait_for must be non-empty text of at most 200 characters.');
    }
    if (args?.wait_for !== undefined && args?.wait_seconds === undefined) {
      throw new Error('wait_for needs wait_seconds.');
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

      if (context && context.persistExecution !== false) {
        await terminalService.admitRegistryTerminal(context);
      }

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

      const resolvedSessionId = conversationSessionId ?? windowId;

      let session = terminalService.getSession(windowId);
      if ((!session || !session.isActive) && context?.persistExecution !== false) {
        try {
          if (!context) throw new Error('Terminal recovery requires an authenticated registry context');
          const admission = await terminalService.admitRegistryTerminal(context);
          session = await terminalService.getOrCreateSession(
            resolvedSessionId,
            { ...admission.securitySettings, windowId, profileId: admission.profileId, nativeRegistryAdmission: admission.receipt },
            context?.employeeId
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

      if (args.wait_seconds === undefined) {
        return this.captureTerminalOutput(
          terminalService,
          session,
          resolvedSessionId,
          windowId,
          reason,
          context,
          args.lastLines
        );
      }

      const waitFor: string | undefined = args.wait_for;
      const { outcome, waitedMs } = await waitForTerminal(
        terminalService,
        windowId,
        Math.min(Math.floor(args.wait_seconds), MAX_VIEW_WAIT_SECONDS),
        waitFor,
        context?.abortSignal
      );
      const latestSession = terminalService.getSession(windowId) ?? session;
      const result = await this.captureTerminalOutput(
        terminalService,
        latestSession,
        resolvedSessionId,
        windowId,
        reason,
        context,
        args.lastLines
      );
      const note = describeViewWait(outcome, waitedMs, waitFor);
      const first = result.content?.[0];
      if (first?.type === 'text') first.text = `${note}\n\n${first.text}`;
      else result.content = [{ type: 'text', text: note }, ...(result.content ?? [])];
      result._meta = { ...(result._meta ?? {}), waitOutcome: outcome, waitedMs };
      return result;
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
        const agentInfo = session.employeeId ? ` (Agent: ${session.employeeId})` : '';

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
          employeeId: s.employeeId,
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
    context?: ToolExecutionContext,
    lastLines?: number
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
        session.employeeId,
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
          session.employeeId
        );
      } catch (snapshotError) {
        console.warn(
          `⚠️ [ViewTerminalTool] Failed to load backlog snapshot for ${session.windowId}:`,
          snapshotError
        );
        return '';
      }
    };

    // Read newest output first. A bounded preview must neither consume
    // unread events nor replace the full view's replay buffer.
    if (lastLines !== undefined) {
      const lines: string[] = [];
      const collect = (text: string) => {
        const chunk = text.trimEnd().split(/\r?\n/);
        for (let i = chunk.length - 1; i >= 0 && lines.length < lastLines; i--) {
          if (chunk[i].trim()) lines.push(chunk[i]);
        }
      };
      for (let i = events.length - 1; i >= 0 && lines.length < lastLines; i--) {
        const event = events[i];
        if (event.type !== 'prompt' && event.type !== 'command_input') {
          collect(formatTerminalEvent(event) ?? '');
        }
      }
      if (!events.length) {
        for (let i = history.length - 1; i >= 0 && lines.length < lastLines; i--) {
          collect(history[i].output ?? '');
        }
        if (!history.length) collect(sanitizeTerminalPreview(await loadBacklogSnapshot()));
      }
      const preview = trimTerminalTextForModel(lines.reverse().join('\n'));
      const state = {
        sessionId, windowId, workingDirectory: session.workingDirectory,
        processStatus: session.activeCommandEntryId ? 'running' : 'idle',
        isProcessRunning: !!session.activeCommandEntryId,
        alternateScreenActive: session.alternateScreenActive,
        output: preview.text, outputTruncatedForChat: preview.truncated,
        originalOutputLength: preview.originalLength,
      };
      return this.finalizeTerminalResult({
        content: [{ type: 'text', text: formatTerminalViewForModel(state, 'Recent output (may include earlier commands).') }],
        isError: false,
        _meta: { toolName: 'terminal_session', sessionId, windowId, headless: true,
          processStatus: state.processStatus, isProcessRunning: state.isProcessRunning,
          delta: false, result: state },
      }, sessionId, windowId, session.employeeId, reason, context);
    }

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
          session.employeeId,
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
        session.employeeId,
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
        session.employeeId,
        reason,
        context
      );
    }

    // Determine if a command is still running (no prompt returned yet)
    const isProcessRunning = !!session.activeCommandEntryId;
    const processStatus = isProcessRunning ? 'running' : 'idle';
    const eventBuffer = newEventSegments.join('\n').trimEnd();
    const historyBuffer = newHistorySegments.join('\n').trimEnd();

    const terminalBuffer = newEventSegments.length > 0 ? eventBuffer : historyBuffer;
    const bufferSource =
      newEventSegments.length > 0 ? 'events' : 'command-history';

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
          text: formatTerminalViewForModel(terminalState, hint),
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
      session.employeeId,
      reason,
      context
    );
  }



  private async finalizeTerminalResult(
    baseResult: CallToolResult,
    sessionId: string,
    windowId: string,
    sessionEmployeeId: string | undefined,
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
      sessionEmployeeId
    );

    await annotateTerminalToolResult({
      employeeId: context?.employeeId ?? sessionEmployeeId,
      sessionId,
      windowId,
      toolResult: augmentedResult,
      loggerPrefix: 'ViewTerminalTool',
    });

    return augmentedResult;
  }
}
