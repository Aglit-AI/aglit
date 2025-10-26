import { CallToolResult } from '@aglit-ai/types';
import { exec } from 'child_process';
import type { ExecException } from 'child_process';
import type { CommandHistoryEntry, TerminalSession } from '../../../../core/terminal-service';
import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';
import { DesktopService } from '../../desktop/desktop-service';
import { pathToFileURL } from 'url';
import * as path from 'path';
import * as fs from 'fs';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { promisify } from 'util';

const storageManager = new FileStorageManager();
const execAsync = promisify(exec);

export class ViewTerminalTool {
  private desktopService?: DesktopService;

  constructor(desktopService?: DesktopService) {
    this.desktopService = desktopService;
  }
  get name(): string {
    return '1p_terminal_view_terminal';
  }

  get id(): string {
    return '1p_terminal_view_terminal';
  }

  get description(): string {
    return 'View the current terminal output by session ID. Shows what is currently visible in the terminal window for the specified session.';
  }

  get shortDescription(): string {
    return 'View terminal session content and history';
  }

  get categories(): string[] {
    return ['Terminal', 'Command Line', 'System'];
  }

  get providerId(): string {
    return 'system';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        listSessions: {
          type: 'boolean',
          description:
            'Set to true to list all active terminal sessions instead of viewing a specific one.',
          default: false,
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    // No specific validation needed
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      if (args.listSessions) {
        return this.listActiveSessions(terminalService);
      }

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

      // Get the session to verify it exists
      const session = terminalService.getSession(sessionId);
      if (!session) {
        return {
          content: [
            {
              type: 'text',
              text: `**Terminal Session Not Found**

Session ID \`${sessionId}\` does not exist or has been closed.

**Available sessions:**
Use \`view_terminal\` without parameters to see active sessions.`,
            },
          ],
          isError: true,
          _meta: {
            error: 'Session not found',
            toolName: 'view_terminal',
            sessionId,
          },
        };
      }

      // Capture terminal output using tmux session name derived from session ID
      return this.captureTerminalOutput(sessionId, session, context);
    } catch (error: any) {
      console.error(`❌ [ViewTerminalTool] Error:`, error);

      return {
        content: [
          {
            type: 'text',
            text: `**View Terminal Error**

**Error:** ${error.message}

**Common issues:**
- Session ID does not exist or has been closed
- Terminal session was not opened in visible mode
- Tmux session has ended

Use without sessionId parameter to list available sessions.`,
          },
        ],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'view_terminal',
          sessionId: context?.sessionId,
        },
      };
    }
  }

  private listActiveSessions(terminalService: TerminalService): CallToolResult {
    const sessions: TerminalSession[] = terminalService.listSessions();

    if (sessions.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: `**No Active Terminal Sessions**

No terminal sessions are currently running.

**To create a session:**
1. Use \`open_terminal\` with \`headless: false\` to create a visible terminal session
2. Use \`terminal_execute_command\` for full commands or \`terminal_type\` for interactive keystrokes
3. Check back here to view terminal output`,
          },
        ],
        isError: false,
        _meta: {
          toolName: 'view_terminal',
          action: 'list_sessions',
          sessionCount: 0,
        },
      };
    }

    const activeSessions = sessions.filter((s: TerminalSession) => s.isActive);
    const inactiveSessions = sessions.filter((s: TerminalSession) => !s.isActive);

    const sessionList = sessions
      .map((session: TerminalSession, index: number) => {
        const statusIcon = session.isActive ? '🟢' : '🔴';
        const statusText = session.isActive ? 'Active' : 'Inactive (Last state)';
        const modeIcon = session.headless ? '👤' : '🖥️';
        const agentInfo = session.agentId ? ` (Agent: ${session.agentId})` : '';

        return `${index + 1}. ${statusIcon} **${session.sessionId}** - ${statusText}${agentInfo}
   - Mode: ${modeIcon} ${session.headless ? 'Headless' : 'Visible'} | Execution: ${session.executionMode}
   - Directory: \`${session.workingDirectory}\`
   - Created: ${session.createdAt.toISOString()}
   - Last Activity: ${session.lastActivity.toISOString()}`;
      })
      .join('\n\n');

    const heading =
      activeSessions.length === sessions.length
        ? `**Active Terminal Sessions** (${sessions.length})`
        : `**Terminal Sessions** (${activeSessions.length} active, ${inactiveSessions.length} inactive)`;

    return {
      content: [
        {
          type: 'text',
          text: `${heading}

${sessionList}

**To view terminal output:**
Use \`view_terminal\` with \`sessionId\` parameter for visible terminal sessions.

**Note:**
- Only visible (non-headless) sessions have terminal output to view.
- Inactive sessions show their last state before closing.

**Legend:**
🟢 Active | 🔴 Inactive | 👤 Headless | 🖥️ Visible`,
        },
      ],
      isError: false,
      _meta: {
        toolName: 'view_terminal',
        action: 'list_sessions',
        sessionCount: sessions.length,
        sessions: sessions.map((s: TerminalSession) => ({
          sessionId: s.sessionId,
          isActive: s.isActive,
          agentId: s.agentId,
          headless: s.headless,
        })),
      },
    };
  }

  private async captureTerminalOutput(
    sessionId: string,
    session: TerminalSession,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    // If this is a headless session, show command history with output
    if (session.headless) {
      if (session.commandHistory.length === 0) {
        const baseResult: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `**Headless Terminal Session**

Session ID \`${sessionId}\` is running in headless mode (no visible terminal window).

**Session Details:**
- **Status:** ${session.isActive ? 'Active' : 'Inactive'}
- **Working Directory:** \`${session.workingDirectory}\`
- **Execution Mode:** ${session.executionMode}
- **Commands Executed:** 0

**Terminal Output:**
\`\`\`
(No commands executed yet)
\`\`\`

**To execute commands:**
- Use \`terminal_execute_command\` with {"command": "echo 'hello world'"} for full commands
- Use \`terminal_type\` for interactive keystrokes (arrow keys, tab completion, etc.)`,
            },
          ],
          isError: false,
          _meta: {
            toolName: 'view_terminal',
            sessionId,
            headless: true,
            commandCount: 0,
          },
        };

        return augmentResultWithTerminalHistory(baseResult, sessionId, session.agentId);
      }

      // Show accumulated terminal buffer for headless sessions
      // This simulates what you'd see scrolling up in a real terminal
      const fullTerminalBuffer = session.commandHistory
        .map((entry: CommandHistoryEntry) => {
          let line = '';
          if (entry.command) {
            // Show the input (what was typed)
            line += entry.command;
            if (entry.output) {
              // Show the output on the next line(s)
              line += '\n' + entry.output;
            }
          }
          return line;
        })
        .filter((line: string) => line.length > 0)
        .join('\n');

      // Limit to last 4K characters to avoid token exhaustion
      const maxChars = 4000;
      const terminalBuffer =
        fullTerminalBuffer.length > maxChars
          ? '...\n' + fullTerminalBuffer.slice(-maxChars)
          : fullTerminalBuffer;

      const isTruncated = fullTerminalBuffer.length > maxChars;

      const baseResult: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `**Headless Terminal Session**

Session ID \`${sessionId}\` | Working Directory: \`${session.workingDirectory}\`

**Terminal Buffer** (what you'd see scrolling up)${isTruncated ? ' - last 4K chars' : ''}:

\`\`\`
${terminalBuffer || '(terminal is empty)'}
\`\`\`

**Session Details:**
- **Status:** ${session.isActive ? 'Active' : 'Inactive'}
- **Execution Mode:** ${session.executionMode}
- **Buffer Entries:** ${session.commandHistory.length}
- **Buffer Size:** ${fullTerminalBuffer.length} chars${isTruncated ? ' (truncated)' : ''}
- **Last Updated:** ${new Date().toISOString()}`,
          },
        ],
        isError: false,
        _meta: {
          toolName: 'view_terminal',
          sessionId,
          headless: true,
          bufferEntries: session.commandHistory.length,
          bufferSize: fullTerminalBuffer.length,
          truncated: isTruncated,
        },
      };

      return augmentResultWithTerminalHistory(baseResult, sessionId, session.agentId);
    }

    // For visible sessions, try to capture tmux output
    const tmuxSessionName = `aglit-terminal-${sessionId}`;

    return new Promise<CallToolResult>(resolve => {
      // Use tmux capture-pane to get the current terminal content
      exec(
        `tmux capture-pane -t "${tmuxSessionName}" -p`,
        async (error: ExecException | null, stdout: string, _stderr: string) => {
          if (error) {
            const baseResult: CallToolResult = {
              content: [
                {
                  type: 'text',
                  text: `**Terminal Output Not Available**

Session ID \`${sessionId}\` exists but no terminal output is available.

**Possible reasons:**
- Terminal window was closed manually
- Session was created in headless mode
- Tmux session has ended

**Session Details:**
- **Status:** ${session.isActive ? 'Active' : 'Inactive'}
- **Mode:** ${session.headless ? 'Headless' : 'Visible'}
- **Working Directory:** \`${session.workingDirectory}\`
- **Commands Executed:** ${session.commandHistory.length}

**To create a new visible session:**
Use \`open_terminal\` with \`headless: false\`.`,
                },
              ],
              isError: true,
              _meta: {
                error: error.message,
                toolName: 'view_terminal',
                sessionId,
                action: 'capture_terminal',
              },
            };

            resolve(augmentResultWithTerminalHistory(baseResult, sessionId, session.agentId));
          } else {
            const fullContent = stdout.trim();
            const lineCount = fullContent.split('\n').length;

            // Limit to last 4K characters to avoid token exhaustion
            const maxChars = 4000;
            const content =
              fullContent.length > maxChars ? '...\n' + fullContent.slice(-maxChars) : fullContent;

            const isTruncated = fullContent.length > maxChars;

            // Try to detect if this looks like a completed or running session
            const isCompleted =
              content.includes('Claude CLI session ended successfully') ||
              content.includes('✅') ||
              content.includes('Analysis complete');

            const isRunning = content.includes('🚀 Starting Claude CLI') && !isCompleted;

            let statusIndicator = '';
            if (isCompleted) {
              statusIndicator = '✅ **Analysis Completed**';
            } else if (isRunning) {
              statusIndicator = '🔄 **Analysis Running**';
            } else if (content.length > 0) {
              statusIndicator = '📊 **Terminal Output**';
            } else {
              statusIndicator = '💻 **Empty Terminal**';
            }

            const resultContent: any[] = [
              {
                type: 'text',
                text: `**Terminal Output: ${sessionId}**

${statusIndicator} | ${lineCount} lines | Session: ${session.isActive ? 'Active' : 'Inactive'}${isTruncated ? ' | Last 4K chars' : ''}

---

\`\`\`
${content || '(Terminal is empty or just started)'}
\`\`\`

---

**Session Info:**
- **Working Directory:** \`${session.workingDirectory}\`
- **Execution Mode:** ${session.executionMode}
- **Output Size:** ${fullContent.length} chars${isTruncated ? ' (truncated)' : ''}
- **Last Updated:** ${new Date().toISOString()}

${isRunning ? '💡 **Tip:** Analysis is still running. Check again in a moment for updates.' : ''}
${isCompleted ? '💬 **Tip:** You can send follow-up commands by typing in the terminal window.' : ''}
${!content ? '🚀 **Tip:** Terminal is ready for commands. Use \`type\` to send input.' : ''}`,
              },
            ];

            // Capture screenshot for visible sessions
            const screenshot = await this.captureTerminalScreenshot(context);
            if (screenshot) {
              resultContent.push({
                type: 'resource_link',
                name: 'Terminal Screenshot',
                uri: screenshot.sessionAssetUri || screenshot.fileUri,
                mimeType: 'image/png',
                description: 'Screenshot of the terminal output',
                _meta: {
                  sessionId,
                  screenshotPath: screenshot.sharedPath,
                  source: 'terminal_auto_capture',
                },
              });
            }

            const baseResult: CallToolResult = {
              content: resultContent,
              isError: false,
              _meta: {
                toolName: 'view_terminal',
                sessionId,
                action: 'capture_terminal',
                lineCount,
                isCompleted,
                isRunning,
                hasContent: content.length > 0,
                outputSize: fullContent.length,
                truncated: isTruncated,
                contentPreview: content.substring(0, 200),
              },
            };

            resolve(augmentResultWithTerminalHistory(baseResult, sessionId, session.agentId));
          }
        }
      );
    });
  }

  /**
   * Capture a screenshot of the terminal window if in visible mode
   */
  private async captureTerminalScreenshot(
    context?: ToolExecutionContext
  ): Promise<{
    fileUri: string;
    sessionAssetUri?: string;
    sharedPath?: string;
  } | null> {
    if (!this.desktopService || !context?.agentId || !context?.sessionId) {
      return null;
    }

    try {
      // Get Terminal.app windows
      const windows = await this.desktopService.getWindows('com.apple.Terminal');
      if (!windows || windows.length === 0) {
        console.log('⚠️ [ViewTerminalTool] No Terminal.app windows found for screenshot');
        return null;
      }

      // Use the frontmost terminal window, or first available
      const targetWindow = windows.find(w => w.isFrontmost) || windows[0];

      // Create screenshots directory
      const screenshotsDir = storageManager.getFullFilePath(
        ['agents', context.agentId, 'sessions', context.sessionId, 'terminal', 'screenshots'],
        { ensureDirectory: true }
      );

      await fs.promises.mkdir(screenshotsDir, { recursive: true });

      // Generate filename with timestamp
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `terminal-${timestamp}.png`;
      const outputPath = path.join(screenshotsDir, filename);

      // Capture screenshot using macOS screencapture
      await execAsync(`screencapture -l ${targetWindow.id} -x -t png "${outputPath}"`);

      // Build URIs
      const fileUri = pathToFileURL(outputPath).toString();
      const encodedAgent = encodeURIComponent(context.agentId);
      const encodedSession = encodeURIComponent(context.sessionId);
      const sessionAssetUri = `/session-assets/${encodedAgent}/${encodedSession}/terminal/screenshots/${encodeURIComponent(filename)}`;
      const sharedPath = `~/.aglit-ai/agents/${context.agentId}/sessions/${context.sessionId}/terminal/screenshots/${filename}`;

      console.log('📸 [ViewTerminalTool] Captured terminal screenshot', {
        agentId: context.agentId,
        sessionId: context.sessionId,
        outputPath,
        sessionAssetUri,
        sharedPath,
      });

      return {
        fileUri,
        sessionAssetUri,
        sharedPath,
      };
    } catch (error) {
      console.warn('⚠️ [ViewTerminalTool] Failed to capture terminal screenshot:', error);
      return null;
    }
  }
}
