import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../../../base-tool';
import { exec } from 'child_process';

export class ViewTerminalTool extends BaseTool {
  get name(): string {
    return 'View Terminal Session';
  }

  get id(): string {
    return 'view_terminal';
  }

  get description(): string {
    return 'View the output of a tmux terminal session to see LLM analysis progress or results. Use this to check what happened in terminal windows opened by browser_analyze or other LLM tools.';
  }

  get category(): string {
    return 'terminal';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        sessionName: {
          type: 'string',
          description: 'Name of the tmux session to view (optional - if not provided, shows all available sessions)'
        },
        lines: {
          type: 'number',
          description: 'Number of lines to capture from the session (default: all visible content)',
          default: 50
        }
      },
      required: []
    };
  }

  validateArgs(args: any): void {
    if (args.lines && (typeof args.lines !== 'number' || args.lines < 1 || args.lines > 1000)) {
      throw new Error('lines must be a number between 1 and 1000');
    }
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.validateArgs(args);

      const { sessionName, lines = 50 } = args;

      // If no session name provided, list all available sessions
      if (!sessionName) {
        return await this.listTmuxSessions();
      }

      // Capture the specified tmux session content
      return await this.captureSessionContent(sessionName, lines);

    } catch (error: any) {
      console.error(`❌ [ViewTerminalTool] Error:`, error);

      return {
        content: [{
          type: 'text',
          text: `**Terminal View Error**

**Error:** ${error.message}

**Common issues:**
- Tmux session does not exist or has ended
- Invalid session name
- Tmux not installed or accessible

Use without sessionName parameter to list available sessions.`
        }],
        isError: true,
        _meta: {
          error: error.message,
          toolName: 'view_terminal',
          sessionName: args.sessionName
        }
      };
    }
  }

  private async listTmuxSessions(): Promise<CallToolResult> {
    return new Promise((resolve) => {
      exec('tmux list-sessions', (error: any, stdout: string, stderr: string) => {
        if (error) {
          resolve({
            content: [{
              type: 'text',
              text: `**No Terminal Sessions Found**

No tmux sessions are currently running. Terminal sessions are created automatically when you use:
- \`browser_analyze\` with \`headless: false\`
- Other LLM tools that open terminal windows

**To create a session:**
1. Run a browser analysis: \`browser_analyze\`
2. Use \`headless: false\` parameter to open terminal windows
3. Check back here to view the session output`
            }],
            isError: false,
            _meta: {
              toolName: 'view_terminal',
              action: 'list_sessions',
              sessionsFound: 0
            }
          });
        } else {
          const sessions = stdout.trim().split('\n').filter(line => line.length > 0);
          const sessionList = sessions.map((session, index) => {
            const parts = session.split(':');
            const sessionName = parts[0];
            const details = parts.slice(1).join(':').trim();
            return `${index + 1}. **${sessionName}** - ${details}`;
          }).join('\n');

          resolve({
            content: [{
              type: 'text',
              text: `**Available Terminal Sessions**

Found ${sessions.length} active tmux session(s):

${sessionList}

**To view a session:**
Use \`view_terminal\` with \`sessionName\` parameter (e.g., "aglit-session-1234567890")

**To interact with a session:**
The terminal windows remain open and you can type commands directly in them.`
            }],
            isError: false,
            _meta: {
              toolName: 'view_terminal',
              action: 'list_sessions',
              sessionsFound: sessions.length,
              sessions: sessions.map(s => s.split(':')[0])
            }
          });
        }
      });
    });
  }

  private async captureSessionContent(sessionName: string, lines: number): Promise<CallToolResult> {
    return new Promise((resolve) => {
      // Use tmux capture-pane to get the session content
      const command = lines > 0
        ? `tmux capture-pane -t "${sessionName}" -p`
        : `tmux capture-pane -t "${sessionName}" -p -S -${lines}`;

      exec(command, (error: any, stdout: string, stderr: string) => {
        if (error) {
          resolve({
            content: [{
              type: 'text',
              text: `**Terminal Session Not Found**

Session "${sessionName}" is not available.

**Possible reasons:**
- Session has ended or was closed
- Session name is incorrect
- Terminal window was manually closed

**Available sessions:**
Use \`view_terminal\` without parameters to see active sessions.`
            }],
            isError: true,
            _meta: {
              error: error.message,
              toolName: 'view_terminal',
              sessionName,
              action: 'capture_content'
            }
          });
        } else {
          const content = stdout.trim();
          const lineCount = content.split('\n').length;

          // Try to detect if this looks like a completed LLM session
          const isCompleted = content.includes('Claude CLI session ended successfully') ||
                            content.includes('✅') ||
                            content.includes('Analysis complete');

          const isRunning = content.includes('🚀 Starting Claude CLI') && !isCompleted;

          let statusIndicator = '';
          if (isCompleted) {
            statusIndicator = '✅ **Session Completed**';
          } else if (isRunning) {
            statusIndicator = '🔄 **Session Running**';
          } else {
            statusIndicator = '📊 **Session Content**';
          }

          resolve({
            content: [{
              type: 'text',
              text: `**Terminal Session: ${sessionName}**

${statusIndicator} | ${lineCount} lines captured

---

\`\`\`
${content}
\`\`\`

---

**Session Info:**
- **Lines captured:** ${lineCount}
- **Status:** ${isCompleted ? 'Completed' : isRunning ? 'Running' : 'Active'}
- **Last updated:** ${new Date().toISOString()}

${isRunning ? '💡 **Tip:** Session is still running. Check again in a moment for updates.' : ''}
${isCompleted ? '💬 **Tip:** You can send follow-up commands by typing in the terminal window.' : ''}`
            }],
            isError: false,
            _meta: {
              toolName: 'view_terminal',
              sessionName,
              action: 'capture_content',
              lineCount,
              isCompleted,
              isRunning,
              contentPreview: content.substring(0, 200)
            }
          });
        }
      });
    });
  }
}