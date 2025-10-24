import { CallToolResult } from '@aglit-ai/types';
import { TerminalService } from '../../../../core/terminal-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { augmentResultWithTerminalHistory } from '../terminal-history-utils';
import { DesktopService } from '../../desktop/desktop-service';
import { pathToFileURL } from 'url';
import * as path from 'path';
import * as fs from 'fs';
import { FileStorageManager } from '../../../../core/file-storage-manager';

const storageManager = new FileStorageManager();

export class TypeTool {
  private desktopService?: DesktopService;

  constructor(desktopService?: DesktopService) {
    this.desktopService = desktopService;
  }
  get name(): string {
    return '1p_terminal_terminal_type';
  }

  get id(): string {
    return '1p_terminal_terminal_type';
  }

  get description(): string {
    return 'Send keystrokes to terminal. To execute commands, end with \\r (carriage return). In JSON: {"text_to_be_typed": "ls\\r"} sends ls+Enter. JSON escape sequences: \\r=Enter, \\n=newline (for heredocs), \\t=Tab, \\x03=Ctrl+C. Multiline heredocs work: "cat>f<<EOF\\nline1\\nEOF\\n\\r". Alternative notation: <Enter>, <Ctrl+C>. Tool handles both correct escaping and over-escaping automatically. Commands wait 1s for output. Slow commands timeout - use view_terminal. Send \\x03 to cancel. Response includes terminal buffer - if no new prompt appears after command, it is still running.';
  }

  get shortDescription(): string {
    return 'Send input to terminal sessions';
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
        text_to_be_typed: {
          type: 'string',
          description:
            'Keystrokes to send. In JSON: \\r = carriage return (Enter/execute), \\n = newline (line separator), \\t = Tab. Examples: Simple command: "pwd\\r" executes pwd. Heredoc: "cat>f<<EOF\\nline1\\nline2\\nEOF\\n\\r" creates multi-line file. Alternative: use angle brackets like "pwd<Enter>". Tool auto-corrects over-escaping so both "ls\\r" and "ls\\\\r" work.',
        },
      },
      required: ['text_to_be_typed'],
    };
  }

  validateArgs(args: any): void {
    if (!args.text_to_be_typed || typeof args.text_to_be_typed !== 'string') {
      throw new Error('text_to_be_typed is required and must be a string');
    }
  }

  async execute(
    terminalService: TerminalService,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    let sessionId: string | undefined;

    try {
      this.validateArgs(args);

      sessionId = context?.sessionId;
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

      const { text_to_be_typed: rawText } = args;

      // Process special key chords like <Ctrl+C>
      let expandedInput = this.expandInputText(rawText);

      // Handle over-escaped sequences from LLM
      // When LLM writes "pwd\\r" in JSON, it becomes literal string "pwd\r" (backslash-r)
      // We need to convert these to actual control characters
      expandedInput = expandedInput
        .replace(/\\r/g, '\r')   // Convert literal \r to carriage return
        .replace(/\\n/g, '\n')   // Convert literal \n to newline
        .replace(/\\t/g, '\t')   // Convert literal \t to tab
        .replace(/\\x([0-9a-fA-F]{2})/g, (_: string, hex: string) =>
          String.fromCharCode(parseInt(hex, 16))
        );

      // Get or create the terminal session
      let session = terminalService.getSession(sessionId);
      const needsRecovery = !session || !session.isActive;

      if (needsRecovery) {
        const reason = !session ? 'not found' : 'inactive (PTY exited)';
        console.log(
          `📝 [TypeTool] Session ${sessionId} ${reason}, creating new session automatically`
        );

        // Auto-create session using terminal profile settings from context
        // Default to headless: false so typing goes to PTY-controlled terminal (tmux)
        const securityOptions: any = {
          headless: false,
        };

        // Use terminal profile settings if available (loaded by terminal-provider)
        const terminalProfileSettings = (context as any)?.terminalProfileSettings;
        if (terminalProfileSettings?.securitySettings) {
          console.log(`🔒 [TypeTool] Using terminal profile settings for auto-created session`);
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
          `✅ [TypeTool] Auto-created session ${sessionId} with executionMode: ${securityOptions.executionMode || 'unrestricted'}`
        );
      }

      // Verify session was successfully created/recovered
      if (!session) {
        return {
          content: [
            {
              type: 'text',
              text: `**Failed to Create Terminal Session**

Unable to create or recover terminal session \`${sessionId}\`.

Please check the terminal service logs for more details.`,
            },
          ],
          isError: true,
          _meta: {
            error: 'Session creation failed',
            sessionId,
          },
        };
      }

      // The input has been processed:
      // 1. JSON parsing converted escape sequences (e.g., "\r" in JSON → CR character)
      // 2. expandInputText processed <Ctrl+C> style chords
      // 3. We converted over-escaped sequences (literal "\r" string → CR character)
      // Now the string may contain actual newlines, tabs, etc. which are legitimate content
      const inputToSend = expandedInput;

      console.log(`⌨️ [TypeTool] Typing into session ${sessionId}: "${rawText}"`);
      console.log(`⌨️ [TypeTool] Processed input (length ${inputToSend.length}):`, JSON.stringify(inputToSend));

      // Determine if we should wait for output (if text includes newline or carriage return, it's likely a command)
      const hasNewline = inputToSend.includes('\n') || inputToSend.includes('\r');

      // Send the input to the terminal and wait for output if it's a command
      const result = await terminalService.sendInput(sessionId, inputToSend, hasNewline);

      // Get the current terminal buffer to show full context
      const updatedSession = terminalService.getSession(sessionId);
      const currentBuffer = updatedSession?.ptyBacklog || '';

      // Truncate buffer if too long (keep last 2000 chars to show recent context)
      const bufferToShow = currentBuffer.length > 2000
        ? '...\n' + currentBuffer.slice(-2000)
        : currentBuffer;

      // Build response with output if available
      let resultText = `**Input Sent to Terminal**

Session: \`${sessionId}\`
Input: \`${rawText}\`
Duration: ${result.duration}ms

**Terminal State Captured**:
- Command/input logged to session history
- Output captured and saved
- Terminal buffer updated

Terminal history is automatically saved to disk for session analysis and replay.`;

      if (result.output && result.output.trim()) {
        resultText += `

**Output:**
\`\`\`
${result.output}
\`\`\``;
      } else if (hasNewline) {
        resultText += `

**Note:** Command executed but no output captured yet. For long-running commands (find, grep on large directories, etc.), use \`view_terminal\` after a brief delay to see the output.`;
      } else {
        resultText += `

**Tip:** Use \`view_terminal\` to see current terminal state or \`snapshot\` to capture complete terminal state.`;
      }

      // Always show the current terminal buffer to provide full context
      resultText += `

**Current Terminal Buffer:**
\`\`\`
${bufferToShow}
\`\`\`

${currentBuffer.length > 2000 ? `(Showing last 2000 characters of ${currentBuffer.length} total)\n\n` : ''}**This shows the full terminal state** - if you see your input at the end without a new prompt, the command may still be running. Wait before sending more input.`;

      const content: any[] = [
        {
          type: 'text',
          text: resultText,
        },
      ];

      // Capture screenshot if in visible mode (non-headless)
      if (!session.headless) {
        const screenshot = await this.captureTerminalScreenshot(context);
        if (screenshot) {
          content.push({
            type: 'resource_link',
            name: 'Terminal Screenshot',
            uri: screenshot.sessionAssetUri || screenshot.fileUri,
            mimeType: 'image/png',
            description: 'Screenshot of the terminal after typing input',
            _meta: {
              sessionId,
              screenshotPath: screenshot.sharedPath,
              source: 'terminal_auto_capture',
            },
          });
        }
      }

      const baseResult: CallToolResult = {
        content,
        isError: false,
        _meta: {
          sessionId,
          input: rawText,
          executionTime: result.duration,
          isHeadless: session.headless,
          hasOutput: !!result.output,
          outputLength: result.output?.length || 0,
          terminal: {
            sessionId,
            agentId: session.agentId,
            rawInput: inputToSend,
            rawInputDisplay: rawText,
            rawOutput: result.output ?? '',
            durationMs: result.duration,
          },
        },
      };

      return augmentResultWithTerminalHistory(baseResult, sessionId, session.agentId);
    } catch (error: any) {
      console.error(`❌ [TypeTool] Error:`, error);

      return {
        content: [
          {
            type: 'text',
            text: `**Type Error**

**Error:** ${error.message}

**Common issues:**
- Session does not exist or is inactive
- Terminal process has ended
- Invalid escape sequences in text

Check session status with \`view_terminal\`.`,
          },
        ],
        isError: true,
        _meta: {
          error: error.message,
          sessionId,
          toolName: 'type',
        },
      };
    }
  }

  private expandInputText(text: string): string {
    const regex = /<([^>]+)>/g;
    let result = '';
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      result += text.slice(lastIndex, match.index);
      const chord = this.translateChord(match[1]);
      result += chord;
      lastIndex = regex.lastIndex;
    }

    result += text.slice(lastIndex);
    return result;
  }

  private translateChord(token: string): string {
    const segments = token
      .split('+')
      .map(segment => segment.trim())
      .filter(Boolean);
    if (segments.length === 0) {
      return `<${token}>`;
    }

    const normalized = segments.map(segment => segment.toLowerCase());
    const keySegment = normalized[normalized.length - 1];
    const modifiers = normalized.slice(0, -1);
    const hasCtrl =
      modifiers.includes('ctrl') || modifiers.includes('control') || modifiers.includes('⌃');
    const hasShift = modifiers.includes('shift') || modifiers.includes('⇧');

    const baseKey = keySegment;

    // Simple key names
    switch (baseKey) {
      case 'enter':
      case 'return':
        // PTY terminals need \r (carriage return) for Enter, not \n
        if (!hasCtrl) return '\r';
        break;
      case 'tab':
        if (!hasCtrl) return '\t';
        break;
      case 'escape':
      case 'esc':
        if (!hasCtrl) return '\x1b';
        break;
      case 'backspace':
      case 'delete':
        if (!hasCtrl) return '\x7f';
        break;
      case 'space':
      case 'spacebar':
        if (!hasCtrl) return ' ';
        break;
    }

    if (hasCtrl) {
      const key = baseKey.toUpperCase();
      if (key.length === 1) {
        const code = key.charCodeAt(0);
        // Only ASCII letters/subset
        if (code >= 64 && code <= 95) {
          return String.fromCharCode(code & 0x1f);
        }
      }

      switch (key) {
        case '[':
          return '\x1b';
        case '\\':
          return '\x1c';
        case ']':
          return '\x1d';
        case '^':
          return '\x1e';
        case '_':
          return '\x1f';
        case '@':
        case 'SPACE':
          return '\x00';
        case 'ENTER':
        case 'RETURN':
          return '\n';
        case 'TAB':
          return '\t';
        default:
          break;
      }
    }

    if (hasShift && baseKey.length === 1) {
      return baseKey.toUpperCase();
    }

    // If we can't interpret the chord, leave it literal so user can see mismatch
    return `<${token}>`;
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
        console.log('⚠️ [TypeTool] No Terminal.app windows found for screenshot');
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
      const { exec } = require('child_process');
      const { promisify } = require('util');
      const execAsync = promisify(exec);

      await execAsync(`screencapture -l ${targetWindow.id} -x -t png "${outputPath}"`);

      // Build URIs
      const fileUri = pathToFileURL(outputPath).toString();
      const encodedAgent = encodeURIComponent(context.agentId);
      const encodedSession = encodeURIComponent(context.sessionId);
      const sessionAssetUri = `/session-assets/${encodedAgent}/${encodedSession}/terminal/screenshots/${encodeURIComponent(filename)}`;
      const sharedPath = `~/.aglit-ai/agents/${context.agentId}/sessions/${context.sessionId}/terminal/screenshots/${filename}`;

      console.log('📸 [TypeTool] Captured terminal screenshot', {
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
      console.warn('⚠️ [TypeTool] Failed to capture terminal screenshot:', error);
      return null;
    }
  }
}
